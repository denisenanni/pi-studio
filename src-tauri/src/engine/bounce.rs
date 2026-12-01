//! Realtime bounce: record the master output (bus 0) to a WAV file while the sequencer plays the
//! song once. The recorder (`sonic-pi-recorder`: In → DiskOut) and a level monitor sit at the tail
//! of the root group, after the master, and start at exactly the moment the first bar sounds.
//! After the last bar, recording continues until the output has been silent for a moment, so
//! reverb and echo tails ring out. scsynth `late` warnings during the run are counted, because in
//! realtime a dropout ends up in the file.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rosc::{OscMessage, OscType};
use serde::Serialize;

use super::osc::{msg, OscSender};
use super::sequencer::{now_ms, Sequencer, Snapshot};

const DISK_FRAMES: i32 = 65_536;

/// Buffer and node ids of one bounce, from an `IdPool`. A set goes back to the pool only when
/// scsynth confirmed `/b_free` for its buffer: until then commands still queued for it (a stalled
/// scsynth may run them much later) can't touch another bounce.
#[derive(Debug, Clone, Copy)]
pub struct Ids { pub buf: i32, pub rec: i32, pub mon: i32, slot: usize, pool: Option<&'static IdPool> }

const POOL_SIZE: usize = 16;

/// 16 id sets, outside every range the app otherwise uses (UI nodes ≤ 30 000, mixer 31 000+,
/// sequencer 200 000+; sample buffers from 0): buffers 4000–4015, nodes 199 950–199 981.
#[derive(Debug)]
pub struct IdPool { taken: Mutex<[bool; POOL_SIZE]> }

/// The app's pool.
pub static IDS: IdPool = IdPool::new();

impl IdPool {
    pub const fn new() -> Self {
        Self { taken: Mutex::new([false; POOL_SIZE]) }
    }
    /// A set no unfinished bounce holds, or `None` when all of them still wait for scsynth.
    pub fn take(&'static self) -> Option<Ids> {
        let mut taken = self.taken.lock().unwrap();
        let slot = taken.iter().position(|t| !t)?;
        taken[slot] = true;
        Some(Ids::of(slot, Some(self)))
    }
}

impl Ids {
    fn of(slot: usize, pool: Option<&'static IdPool>) -> Self {
        let n = slot as i32;
        Ids { buf: 4000 + n, rec: 199_950 + 2 * n, mon: 199_951 + 2 * n, slot, pool }
    }
    /// scsynth answered `/b_free` for this buffer (done or fail): everything queued for these ids
    /// has run (scsynth handles buffer commands in order), so another bounce may use them.
    pub fn release(self) {
        if let Some(pool) = self.pool {
            pool.taken.lock().unwrap()[self.slot] = false;
        }
    }
    /// Test ids outside any pool.
    #[cfg(test)]
    pub fn next() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        Ids::of(NEXT.fetch_add(1, Ordering::SeqCst) as usize % POOL_SIZE, None)
    }
}
/// Time to prepare before the first bar sounds.
pub const LEAD_MS: f64 = 150.0;
/// Tail: stop once the monitored level stays below −72 dB this long (min/max tail length).
/// The goal is a file whose last 0.5 s peaks below −60 dB, but `sonic-pi-amp_stereo_monitor`
/// reads ≈ RMS, ~7 dB under the sample peaks, so the threshold keeps a 12 dB margin.
const SILENCE: f32 = 0.000_251; // 10^(−72/20)
const QUIET_MS: f64 = 500.0;
const MIN_TAIL_MS: f64 = 500.0;
const MAX_TAIL_MS: f64 = 15_000.0;
/// The recorder stops this long after the tail detector decides, so the timetagged stop reaches
/// scsynth before that moment is rendered.
const STOP_LEAD_MS: f64 = 100.0;
/// Stopping or cleaning up a bounce is timed at least this long after the recorder's start (`t0`),
/// so it can't run before the timetagged `/s_new` and leave the recorder running afterwards.
const AFTER_START_MS: f64 = 5.0;

/// The timetag for a stop / cleanup that must not run before the recorder started at `t0`:
/// `t0 + AFTER_START_MS` while that's still ahead, else as soon as possible.
fn not_before_start(t0: f64) -> Option<f64> {
    let at = t0 + AFTER_START_MS;
    (at > now_ms()).then_some(at)
}
/// How long to wait for scsynth to confirm opening / closing the file. That takes milliseconds,
/// but under CPU load its command thread lagged by seconds (3 s and 5 s timeouts both failed while
/// the file was fine); only a dead server takes 30 s.
const REPLY_TIMEOUT: Duration = Duration::from_secs(30);
/// After a Cancel or failure, how long each cleanup step waits for scsynth. Short: the user wants
/// to bounce again, and the id pool keeps a later bounce safe even if scsynth answers after that.
const CLEANUP_TIMEOUT: Duration = if cfg!(test) { Duration::from_secs(1) } else { Duration::from_secs(5) };
/// A file shorter than the bounce by more than this lost audio. Clean bounces measured within
/// ±5 ms and one CoreAudio block is ~12 ms (→ 30 ms); on top, the audio device's clock drifts from
/// the system clock by up to ~100 ppm (→ 200 ppm of the length: 0.12 s on a 10-minute bounce).
const LOST_TOLERANCE_S: f64 = 0.03;
const LOST_TOLERANCE_PPM: f64 = 200.0;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum BounceEvent {
    #[serde(rename_all = "camelCase")]
    Progress { seconds: f64, total_seconds: f64 },
    #[serde(rename_all = "camelCase")]
    Done { path: String, seconds: f64, late: u32, peak: f32, lost_seconds: f64 },
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}

/// What a bounce plays: exactly `..to_bar` once — no cycle, and never the metronome (the click
/// goes through the master, so it would end up in the file).
pub fn bounce_snapshot(mut s: Snapshot, to_bar: f64) -> Snapshot {
    s.cycle = None;
    s.length_bars = to_bar;
    s.metronome = None;
    s
}

/// Audio lost in a bounce of `seconds` whose (trimmed) file holds `file_s`; 0 within the tolerance.
fn reported_lost(seconds: f64, file_s: f64) -> f64 {
    let lost = seconds - file_s;
    if lost > LOST_TOLERANCE_S + seconds * LOST_TOLERANCE_PPM / 1e6 { lost } else { 0.0 }
}

/// Decides when the tail after the last bar is over: the monitored level (≈ RMS) must stay below
/// `SILENCE` (−72 dB, see there) for `QUIET_MS`, with at least `MIN_TAIL_MS` and at most `MAX_TAIL_MS` after `end_ms`.
#[derive(Debug, Clone)]
pub struct TailDetector {
    end_ms: f64,
    quiet_since: Option<f64>,
}

impl TailDetector {
    pub fn new(end_ms: f64) -> Self {
        Self { end_ms, quiet_since: None }
    }
    /// Feed the output level from `sonic-pi-amp_stereo_monitor` (linear, ≈ RMS) measured at `now` (unix ms).
    pub fn level(&mut self, now: f64, level: f32) {
        if now < self.end_ms {
            return;
        }
        if level < SILENCE {
            self.quiet_since.get_or_insert(now);
        } else {
            self.quiet_since = None;
        }
    }
    pub fn done(&self, now: f64) -> bool {
        let tail = now - self.end_ms;
        let quiet_long = self.quiet_since.is_some_and(|q| now - q >= QUIET_MS);
        (tail >= MIN_TAIL_MS && quiet_long) || tail >= MAX_TAIL_MS
    }
}

/// Open the WAV file for writing (blocking until scsynth confirms). On failure or Cancel it
/// reports which command scsynth may still have queued; the caller hands that to `abandon`.
fn open_file(out: &OscSender, rx: &Receiver<OscMessage>, ids: Ids, path: &str, cancel: &AtomicBool, timeout: Duration) -> Result<(), (Wait, Pending)> {
    let send = |m: Vec<OscMessage>| out.send_bundle(m, None).map_err(|e| (Wait::Fail(e), Pending::Alloc));
    send(vec![msg("/b_alloc", vec![OscType::Int(ids.buf), OscType::Int(DISK_FRAMES), OscType::Int(2)])])?;
    wait_done(rx, "/b_alloc", ids.buf, timeout, cancel).map_err(|w| (w, Pending::Alloc))?;
    send(vec![msg("/b_write", vec![
        OscType::Int(ids.buf), OscType::String(path.into()), OscType::String("wav".into()),
        OscType::String("int24".into()), OscType::Int(0), OscType::Int(0), OscType::Int(1),
    ])]).map_err(|(w, _)| (w, Pending::Write))?;
    wait_done(rx, "/b_write", ids.buf, timeout, cancel).map_err(|w| (w, Pending::Write))
}

/// Start the recorder and the level monitor at `t0` (unix ms), tail of the root group.
fn start_recorder(out: &OscSender, ids: Ids, t0: f64) -> Result<(), String> {
    out.send_bundle(
        vec![
            msg("/s_new", vec![
                OscType::String("sonic-pi-recorder".into()), OscType::Int(ids.rec), OscType::Int(1), OscType::Int(0),
                OscType::String("out-buf".into()), OscType::Int(ids.buf), OscType::String("in_bus".into()), OscType::Int(0),
            ]),
            msg("/s_new", vec![
                OscType::String("sonic-pi-amp_stereo_monitor".into()), OscType::Int(ids.mon), OscType::Int(1), OscType::Int(0),
                OscType::String("bus".into()), OscType::Int(0),
            ]),
        ],
        Some(t0),
    )
}

/// Start a bounce of bars `from_bar..to_bar`: stop playback, open the file, start the recorder at
/// `t0` (= now + `LEAD_MS`) and play the song once from there. Run `watch` on the result.
/// Every early exit goes through `abandon`; a Cancel is emitted at once, before that cleanup.
#[allow(clippy::too_many_arguments)]
pub fn start(
    out: OscSender, rx: Receiver<OscMessage>, ids: Ids, seq: &Mutex<Option<Sequencer>>, late: Arc<AtomicU32>,
    path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot, cancel: Arc<AtomicBool>,
    timeout: Duration, emit: &dyn Fn(BounceEvent),
) -> Result<Watch, Stop> {
    let snapshot = bounce_snapshot(snapshot, to_bar);
    let bar_ms = snapshot.beats_per_bar * 60_000.0 / snapshot.bpm.max(1.0);
    // Lock the sequencer only for stop / play: opening the file waits for scsynth (seconds when it
    // is slow), and Stop, MIDI and quit need the sequencer meanwhile.
    // (each guard is a temporary, released at the end of its statement).
    seq.lock().unwrap().as_ref().ok_or("engine not running")?.stop();
    if let Err((why, pending)) = open_file(&out, &rx, ids, &path, &cancel, timeout) {
        if why == Wait::Cancelled {
            emit(BounceEvent::Cancelled); // the UI hears it at once; the cleanup may take a while
        }
        abandon(&out, &rx, ids, pending, &why, &path, true, timeout, None);
        return Err(match why {
            Wait::Cancelled => Stop::Cancelled(pending),
            Wait::Fail(e) | Wait::Timeout(e) if pending == Pending::Write => Stop::Failed(format!("cannot write {path}: {e}")),
            Wait::Fail(e) | Wait::Timeout(e) => Stop::Failed(e),
        });
    }
    // The file is open: from here on a failure must close it again.
    let late_before = late.load(Ordering::SeqCst);
    let t0 = now_ms() + LEAD_MS;
    let played = start_recorder(&out, ids, t0).and_then(|()| {
        seq.lock().unwrap().as_ref().ok_or_else(|| "engine not running".to_string())?.play(from_bar, 0.0, snapshot, Some(t0));
        Ok(())
    });
    if let Err(e) = played {
        // The recorder's /s_new is timed at t0: clean up only after it, or it starts afterwards.
        abandon(&out, &rx, ids, Pending::Open, &Wait::Fail(e.clone()), &path, true, timeout, not_before_start(t0));
        return Err(Stop::Failed(e));
    }
    Ok(Watch {
        out, rx, path, t0, ids, timeout,
        end_ms: t0 + (to_bar - from_bar).max(0.0) * bar_ms,
        cancel,
        late,
        late_before,
    })
}

/// The one bounce that may run at a time, and its cancel flag.
#[derive(Default)]
pub struct Slot(Mutex<Option<Arc<AtomicBool>>>);

impl Slot {
    /// Reserve the slot (error if a bounce runs), then call `launch` with the new cancel flag —
    /// without holding the lock, so Cancel never waits. If `launch` fails, nothing runs: free the
    /// slot again. On success it stays taken until `free` (the bounce thread has ended, cleanup included).
    pub fn launch(&self, launch: impl FnOnce(Arc<AtomicBool>) -> Result<(), String>) -> Result<(), String> {
        let cancel = {
            let mut active = self.0.lock().unwrap();
            if let Some(why) = Self::busy_reason(active.as_ref()) {
                return Err(why);
            }
            let cancel = Arc::new(AtomicBool::new(false));
            *active = Some(cancel.clone());
            cancel
        };
        let r = launch(cancel);
        if r.is_err() {
            self.free();
        }
        r
    }
    pub fn free(&self) {
        self.0.lock().unwrap().take();
    }
    /// Why a new bounce can't start now (asked before the save dialog), or `None`.
    pub fn busy(&self) -> Option<String> {
        Self::busy_reason(self.0.lock().unwrap().as_ref())
    }
    fn busy_reason(active: Option<&Arc<AtomicBool>>) -> Option<String> {
        let flag = active?;
        Some(if flag.load(Ordering::SeqCst) {
            "the cancelled bounce is still closing its file — try again in a moment".into()
        } else {
            "a bounce is already running".into()
        })
    }
    pub fn cancel(&self) {
        if let Some(flag) = self.0.lock().unwrap().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// Run a whole bounce on its own thread: open the file, play, watch the tail, close. Returns at
/// once — scsynth can take seconds to answer, and the caller (the UI) must not wait for it.
/// Every outcome arrives through `emit`; `finished` runs last — after any cleanup a Cancel needed
/// (scsynth may still be closing the file after `Cancelled` was emitted).
#[allow(clippy::too_many_arguments)]
pub fn spawn(
    out: OscSender, rx: Receiver<OscMessage>, ids: Ids, seq: Arc<Mutex<Option<Sequencer>>>, late: Arc<AtomicU32>,
    path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot, cancel: Arc<AtomicBool>,
    emit: impl Fn(BounceEvent) + Send + 'static, finished: impl FnOnce() + Send + 'static,
) -> Result<(), String> {
    std::thread::Builder::new()
        .name("sonicx-bounce".into())
        .spawn(move || {
            match start(out, rx, ids, &seq, late, path, from_bar, to_bar, snapshot, cancel, REPLY_TIMEOUT, &emit) {
                Ok(w) => watch(w, &emit),
                Err(Stop::Cancelled(_)) => {} // emitted and cleaned up in `start`
                Err(Stop::Failed(e)) => emit(BounceEvent::Error { message: e }),
            }
            finished();
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub struct Watch {
    pub out: OscSender,
    pub rx: Receiver<OscMessage>,
    pub path: String,
    pub ids: Ids,
    pub timeout: Duration,
    pub t0: f64,
    pub end_ms: f64,
    pub cancel: Arc<AtomicBool>,
    pub late: Arc<AtomicU32>,
    pub late_before: u32,
}

/// Runs on its own thread: tracks levels, ends after the tail (or on cancel), closes the file.
pub fn watch(w: Watch, emit: impl Fn(BounceEvent)) {
    let total = (w.end_ms - w.t0) / 1000.0;
    let mut peak: f32 = 0.0;
    let mut tail = TailDetector::new(w.end_ms);
    let mut last_progress = 0.0;
    let mut cancelled = false;
    loop {
        if w.cancel.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        if let Ok(m) = w.rx.recv_timeout(Duration::from_millis(50))
            && m.addr == "/sonic-pi/amp"
            && let [OscType::Int(node), _, OscType::Float(l), OscType::Float(r), ..] = m.args.as_slice()
            && *node == w.ids.mon
        {
            let level = l.abs().max(r.abs());
            peak = peak.max(level);
            tail.level(now_ms(), level);
        }
        let now = now_ms();
        if now - last_progress >= 250.0 {
            last_progress = now;
            emit(BounceEvent::Progress { seconds: ((now - w.t0) / 1000.0).clamp(0.0, total), total_seconds: total });
        }
        if tail.done(now) {
            break;
        }
    }
    // Stop on an exact sample a moment from now (cancel: at once). Timetagged, the stop lands
    // there in audio time even when scsynth processes commands late, so the file can't be padded
    // by a lag and a short file means lost audio.
    let stop_at = if cancelled { not_before_start(w.t0) } else { Some(now_ms() + STOP_LEAD_MS) };
    let seconds = (stop_at.unwrap_or_else(now_ms) - w.t0) / 1000.0;
    let closed = close_file(&w.out, &w.rx, w.ids, stop_at, w.timeout, &w.cancel);
    // Cancelled while recording or while waiting for the close: the UI hears it at once, then the
    // file goes — after scsynth has finished closing it (`abandon`).
    if closed == Err(Wait::Cancelled) {
        emit(BounceEvent::Cancelled);
        abandon(&w.out, &w.rx, w.ids, Pending::Close, &Wait::Cancelled, &w.path, true, w.timeout, None);
        return;
    }
    // A close that timed out or failed: report it, keep the file (the recording may be complete).
    if let Err(Wait::Timeout(e) | Wait::Fail(e)) = &closed {
        emit(BounceEvent::Error { message: e.clone() });
        return;
    }
    if cancelled || w.cancel.load(Ordering::SeqCst) {
        // Cancel came after scsynth confirmed the close: nothing pending, just drop the file.
        emit(BounceEvent::Cancelled);
        let _ = std::fs::remove_file(PathBuf::from(&w.path));
        return;
    }
    // A lagging server keeps recording until it gets to /n_free: cut the file back to the length
    // decided here (song + tail).
    // A file shorter than the bounce lost audio (CoreAudio skipped callbacks): `late` can't see
    // that, so report it.
    // Only a failed close is a failed bounce: if the closed file can't be trimmed or measured,
    // it still exists and plays — report Done (logged, without lost-audio info).
    let finish = |path: &str| -> Result<f64, String> {
        let path = PathBuf::from(path);
        let rate = super::wav::info(&path)?.sample_rate;
        super::wav::trim(&path, (seconds * rate as f64).round() as u64)?;
        let file_s = super::wav::info(&path)?.frames() as f64 / rate as f64;
        Ok(reported_lost(seconds, file_s))
    };
    let trimmed = closed.map(|()| finish(&w.path).unwrap_or_else(|e| {
        println!("[bounce] {}: not trimmed / measured: {e}", w.path);
        0.0
    }));
    match trimmed {
        Ok(lost_seconds) => emit(BounceEvent::Done {
            path: w.path,
            seconds,
            late: w.late.load(Ordering::SeqCst).saturating_sub(w.late_before),
            peak,
            lost_seconds,
        }),
        Err(e) => emit(BounceEvent::Error { message: format!("{e:?}") }), // handled above
    }
}

/// Stop the recorder and monitor, close the file and free the buffer — all in one audio block at
/// `at` (unix ms), or as soon as possible with `None` — and wait until scsynth confirms.
/// The buffer is freed in the same bundle: a separate, untimed /b_free could overtake the close.
fn close_file(out: &OscSender, rx: &Receiver<OscMessage>, ids: Ids, at: Option<f64>, timeout: Duration, cancel: &AtomicBool) -> Result<(), Wait> {
    out.send_bundle(vec![
        msg("/n_free", vec![OscType::Int(ids.rec)]),
        msg("/n_free", vec![OscType::Int(ids.mon)]),
        msg("/b_close", vec![OscType::Int(ids.buf)]),
        msg("/b_free", vec![OscType::Int(ids.buf)]),
    ], at).map_err(Wait::Fail)?;
    let r = wait_done(rx, "/b_free", ids.buf, timeout, cancel);
    if matches!(r, Ok(()) | Err(Wait::Fail(_))) {
        ids.release();
    }
    r
}

/// The last scsynth command of a bounce that may still be queued when it is abandoned.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Pending {
    /// `/b_alloc` sent, file not touched yet.
    Alloc,
    /// `/b_write` sent: scsynth may (still) create the file.
    Write,
    /// The file is confirmed open; nothing pending (the recorder may run).
    Open,
    /// The close bundle (…, `/b_close`, `/b_free`) is sent, possibly timetagged ahead.
    Close,
}

/// Why a bounce step stopped early.
#[derive(Debug, PartialEq)]
pub enum Stop { Cancelled(Pending), Failed(String) }

impl From<String> for Stop { fn from(e: String) -> Self { Stop::Failed(e) } }
impl From<&str> for Stop { fn from(e: &str) -> Self { Stop::Failed(e.into()) } }

/// How waiting for a reply ended, if not with `/done`.
#[derive(Debug, Clone, PartialEq)]
pub enum Wait { Cancelled, Fail(String), Timeout(String) }

/// The one way out of a bounce that didn't finish normally (cancel, timeout, failure).
/// 1. Find out how the `pending` command ended: after a Cancel wait for its reply (bounded); a
///    timeout or `/fail` already says it.
/// 2. Queue what is still needed — FIFO behind the pending command, so safe even if it is late:
///    close the file if it may be open, free the buffer — and wait for `/done /b_free` (bounded).
/// 3. Delete the file only if it is ours (scsynth confirmed `/b_write`, or we recorded into it)
///    and `delete_if_ours` (nothing usable came out). Never a file scsynth didn't open: it may be
///    the user's old take they chose to overwrite.
#[allow(clippy::too_many_arguments)]
fn abandon(out: &OscSender, rx: &Receiver<OscMessage>, ids: Ids, pending: Pending, why: &Wait, path: &str, delete_if_ours: bool, timeout: Duration, at: Option<f64>) {
    let never = AtomicBool::new(false);
    let timeout = timeout.min(CLEANUP_TIMEOUT);
    let last = match pending { Pending::Alloc => "/b_alloc", Pending::Write => "/b_write", Pending::Open => "", Pending::Close => "/b_free" };
    let outcome = match why {
        Wait::Cancelled if !last.is_empty() => wait_done(rx, last, ids.buf, timeout, &never),
        other if last.is_empty() => { let _ = other; Ok(()) }
        other => Err(other.clone()),
    };
    if let Err(e) = &outcome {
        println!("[bounce] abandoned while waiting for {last}: {e:?}");
    }
    if pending == Pending::Close && matches!(outcome, Ok(()) | Err(Wait::Fail(_))) {
        ids.release(); // the close bundle's /b_free was answered
    }
    let ours = match pending {
        Pending::Alloc => false,
        Pending::Write => outcome.is_ok(),
        Pending::Open | Pending::Close => true,
    };
    if pending != Pending::Close {
        let mut msgs = Vec::new();
        if pending == Pending::Open {
            msgs.push(msg("/n_free", vec![OscType::Int(ids.rec)]));
            msgs.push(msg("/n_free", vec![OscType::Int(ids.mon)]));
        }
        if pending != Pending::Alloc {
            msgs.push(msg("/b_close", vec![OscType::Int(ids.buf)]));
        }
        msgs.push(msg("/b_free", vec![OscType::Int(ids.buf)]));
        let _ = out.send_bundle(msgs, at);
        match wait_done(rx, "/b_free", ids.buf, timeout, &never) {
            Ok(()) | Err(Wait::Fail(_)) => ids.release(),
            Err(e) => println!("[bounce] abandoned: buffer {} not confirmed free, ids stay reserved: {e:?}", ids.buf),
        }
    }
    if ours && delete_if_ours {
        let _ = std::fs::remove_file(path);
    }
}

/// Wait for scsynth's reply to buffer command `cmd` on buffer `buf`. Only a reply naming this
/// buffer counts: a late reply of an abandoned bounce (other buffer) must not confirm ours.
fn wait_done(rx: &Receiver<OscMessage>, cmd: &str, buf: i32, timeout: Duration, cancel: &AtomicBool) -> Result<(), Wait> {
    let deadline = Instant::now() + timeout;
    loop {
        // Check Cancel at least every 50 ms: a slow scsynth must not keep the user waiting.
        if cancel.load(Ordering::SeqCst) {
            return Err(Wait::Cancelled);
        }
        let left = deadline.checked_duration_since(Instant::now()).ok_or_else(|| Wait::Timeout(format!("{cmd}: no reply")))?;
        let m = match rx.recv_timeout(left.min(Duration::from_millis(50))) {
            Ok(m) => m,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err(Wait::Timeout(format!("{cmd}: no reply"))),
        };
        let first = match m.args.first() { Some(OscType::String(s)) => s.as_str(), _ => "" };
        if first != cmd {
            continue;
        }
        let bufs: Vec<i32> = m.args.iter().filter_map(|a| match a { OscType::Int(b) => Some(*b), _ => None }).collect();
        // /done carries the buffer number; a /fail may not — then it can only be ours if it names none.
        if m.addr == "/done" && matches!(m.args.get(1), Some(OscType::Int(b)) if *b == buf) { return Ok(()); }
        if m.addr == "/fail" && (bufs.is_empty() || bufs.contains(&buf)) { return Err(Wait::Fail(format!("{:?}", m.args))); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const END: f64 = 10_000.0;
    /// Feed a level every 50 ms (like the monitor) from `from` to `to`; return when it said done.
    fn run(t: &mut TailDetector, from: f64, to: f64, level: impl Fn(f64) -> f32) -> Option<f64> {
        let mut now = from;
        while now <= to {
            t.level(now, level(now));
            if t.done(now) { return Some(now); }
            now += 50.0;
        }
        None
    }

    #[test]
    fn silence_after_the_end_stops_after_the_minimum_tail() {
        let mut t = TailDetector::new(END);
        assert_eq!(run(&mut t, END - 1_000.0, END + 20_000.0, |_| 0.0), Some(END + MIN_TAIL_MS));
    }

    #[test]
    fn waits_for_a_reverb_tail_to_die_away() {
        // loud until 3 s after the end, then silent → done 0.5 s into the silence
        let mut t = TailDetector::new(END);
        assert_eq!(run(&mut t, END, END + 20_000.0, |now| if now < END + 3_000.0 { 0.2 } else { 0.0 }), Some(END + 3_000.0 + QUIET_MS));
    }

    #[test]
    fn a_short_dip_is_not_silence() {
        let mut t = TailDetector::new(END);
        // silent for 300 ms, sound again, then silent for good from +2 s
        let lvl = |now: f64| { let d = now - END; if (1_000.0..1_300.0).contains(&d) || d >= 2_000.0 { 0.0 } else { 0.1 } };
        assert_eq!(run(&mut t, END, END + 20_000.0, lvl), Some(END + 2_000.0 + QUIET_MS));
    }

    #[test]
    fn a_quiet_tail_at_minus_66_db_is_not_silence() {
        // The monitor reads ≈ RMS, ~7 dB under the peaks: −66 dB on the monitor is still an audible
        // tail in the file (−59 dB peak). Loud until +2 s, −66 dB until +4 s, then silent.
        let mut t = TailDetector::new(END);
        let lvl = |now: f64| { let d = now - END; if d < 2_000.0 { 0.1 } else if d < 4_000.0 { 0.0005 } else { 0.0 } };
        assert_eq!(run(&mut t, END, END + 20_000.0, lvl), Some(END + 4_000.0 + QUIET_MS));
    }

    #[test]
    fn endless_sound_is_cut_at_the_maximum_tail() {
        let mut t = TailDetector::new(END);
        assert_eq!(run(&mut t, END, END + 30_000.0, |_| 0.5), Some(END + MAX_TAIL_MS));
    }

    #[test]
    fn silence_before_the_end_does_not_count() {
        let mut t = TailDetector::new(END);
        run(&mut t, 0.0, END - 50.0, |_| 0.0);
        assert!(!t.done(END + 100.0));
    }

    #[test]
    fn starting_a_bounce_does_not_hold_the_sequencer_while_the_file_opens() {
        // A slow "scsynth": open_file waits 1 s for /b_alloc, which then fails.
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            let Ok((_, from)) = server.recv_from(&mut buf) else { return };
            std::thread::sleep(Duration::from_millis(1_000));
            let fail = msg("/fail", vec![OscType::String("/b_alloc".into()), OscType::String("slow".into())]);
            let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(fail)).unwrap(), from);
        });
        let link = super::super::osc::OscLink::connect(port, |_| {}).unwrap();
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let (out, rx, s2) = (link.sender().unwrap(), link.subscribe(), seq.clone());
        let bouncing = std::thread::spawn(move || {
            start(out, rx, Ids::next(), &s2, Arc::default(), "/nonexistent/x.wav".into(), 0.0, 2.0, snap, Arc::default(), Duration::from_millis(500), &|_| {}).map(|_| ())
        });
        std::thread::sleep(Duration::from_millis(300)); // start() is now waiting for /b_alloc
        let free = seq.try_lock().is_ok();
        let result = bouncing.join().unwrap();
        assert!(result.is_err(), "the server failed /b_alloc, so the bounce must fail");
        assert!(free, "the sequencer was locked while waiting for scsynth — Stop / MIDI / quit would hang");
    }

    /// The buffer number of the first `cmd` message in an OSC packet (like scsynth echoes it).
    fn bufnum_in(packet: &[u8], cmd: &str) -> i32 {
        let Ok((_, p)) = rosc::decoder::decode_udp(packet) else { return -1 };
        let msgs = match p { rosc::OscPacket::Bundle(b) => b.content, m => vec![m] };
        msgs.into_iter().find_map(|p| match p {
            rosc::OscPacket::Message(m) if m.addr == cmd => match m.args.first() { Some(OscType::Int(b)) => Some(*b), _ => None },
            _ => None,
        }).unwrap_or(-1)
    }

    /// A fake scsynth that answers the first packet it gets (the close bundle) with
    /// `/done /b_free` (its last command) after `delay_ms`, or never with `None`.
    fn slow_server(delay_ms: Option<u64>) -> super::super::osc::OscLink {
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            let Ok((n, from)) = server.recv_from(&mut buf) else { return };
            let Some(delay) = delay_ms else { return };
            std::thread::sleep(Duration::from_millis(delay));
            let done = msg("/done", vec![OscType::String("/b_free".into()), OscType::Int(bufnum_in(&buf[..n], "/b_free"))]);
            let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
        });
        super::super::osc::OscLink::connect(port, |_| {}).unwrap()
    }

    /// A fake scsynth that answers each listed command with `/done <cmd>` after its delay (ms).
    fn answering(delays: &'static [(&'static str, u64)]) -> super::super::osc::OscLink {
        recording(delays).0
    }

    /// Like `answering`, and logs (address, ms since start) of every message it receives. Like
    /// scsynth it creates the file when it confirms `/b_write`.
    #[allow(clippy::type_complexity)]
    fn recording(delays: &'static [(&'static str, u64)]) -> (super::super::osc::OscLink, Arc<Mutex<Vec<(String, u128)>>>) {
        recording_with(delays, &[])
    }

    /// `recording`, and answers the commands in `fails` with `/fail <cmd>` at once (no file).
    #[allow(clippy::type_complexity)]
    fn recording_with(delays: &'static [(&'static str, u64)], fails: &'static [&'static str]) -> (super::super::osc::OscLink, Arc<Mutex<Vec<(String, u128)>>>) {
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let (seen, t0) = (log.clone(), Instant::now());
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            while let Ok((n, from)) = server.recv_from(&mut buf) {
                let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
                let msgs = match packet { rosc::OscPacket::Bundle(b) => b.content, m => vec![m] };
                for p in msgs {
                    let rosc::OscPacket::Message(m) = p else { continue };
                    seen.lock().unwrap().push((m.addr.clone(), t0.elapsed().as_millis()));
                    let bufnum = match m.args.first() { Some(OscType::Int(b)) => *b, _ => -1 };
                    if fails.contains(&m.addr.as_str()) {
                        let fail = msg("/fail", vec![OscType::String(m.addr.clone()), OscType::String("refused".into()), OscType::Int(bufnum)]);
                        let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(fail)).unwrap(), from);
                    } else if let Some((cmd, delay)) = delays.iter().find(|(c, _)| *c == m.addr) {
                        let (out, done) = (server.try_clone().unwrap(), msg("/done", vec![OscType::String(cmd.to_string()), OscType::Int(bufnum)]));
                        let (delay, file) = (*delay, match (m.addr.as_str(), m.args.get(1)) { ("/b_write", Some(OscType::String(f))) => Some(f.clone()), _ => None });
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(delay));
                            if let Some(f) = file { let _ = std::fs::write(f, b"RIFF"); }
                            let _ = out.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
                        });
                    }
                }
            }
        });
        (super::super::osc::OscLink::connect(port, |_| {}).unwrap(), log)
    }

    /// When `addr` first reached the fake server (ms), if at all.
    fn arrived(log: &Mutex<Vec<(String, u128)>>, addr: &str) -> Option<u128> {
        log.lock().unwrap().iter().find(|(a, _)| a == addr).map(|(_, t)| *t)
    }

    #[test]
    fn a_slow_server_opening_the_file_is_not_a_failure() {
        // Under CPU load /b_alloc was confirmed after more than 3 s.
        let link = answering(&[("/b_alloc", 4_000), ("/b_write", 0)]);
        let r = open_file(&link.sender().unwrap(), &link.subscribe(), Ids::next(), "/tmp/x.wav", &AtomicBool::new(false), REPLY_TIMEOUT);
        assert!(r.is_ok(), "opened after 4 s, but: {r:?}");
    }

    #[test]
    fn the_recorder_stops_at_the_chosen_moment_in_one_block() {
        // Timetagged, scsynth stops recording on that exact sample however late it processes the
        // bundle — so a short file always means lost audio (a lag can't pad it).
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let link = super::super::osc::OscLink::connect(port, |_| {}).unwrap();
        let stop_at = now_ms() + 100.0;
        let out = link.sender().unwrap();
        std::thread::spawn(move || { let _ = close_file(&out, &link.subscribe(), Ids::next(), Some(stop_at), Duration::from_millis(300), &AtomicBool::new(false)); });
        let mut buf = [0u8; 2048];
        let (n, _) = server.recv_from(&mut buf).unwrap();
        let Ok((_, rosc::OscPacket::Bundle(b))) = rosc::decoder::decode_udp(&buf[..n]) else { panic!("not a bundle") };
        let at_ms = (b.timetag.seconds as f64 - 2_208_988_800.0) * 1000.0 + b.timetag.fractional as f64 / 4_294_967_296.0 * 1000.0;
        assert!((at_ms - stop_at).abs() < 1.0, "bundle timed {:.1} ms from the stop time", at_ms - stop_at);
        let addrs: Vec<String> = b.content.iter().filter_map(|p| match p { rosc::OscPacket::Message(m) => Some(m.addr.clone()), _ => None }).collect();
        // The buffer is freed in the same timed bundle: an untimed /b_free could overtake the close.
        assert_eq!(addrs, ["/n_free", "/n_free", "/b_close", "/b_free"]);
    }

    #[test]
    fn cancel_while_ringing_out_waits_for_the_timed_close_before_deleting() {
        // The close bundle (…, /b_close, /b_free) is out; scsynth confirms it 300 ms later. Cancel at 50 ms.
        let path = super::super::wav::tests::write_wav("cancel-close.wav", 44_100, false);
        let (link, log) = recording(&[("/b_close", 300), ("/b_free", 300)]);
        let cancel = Arc::new(AtomicBool::new(false));
        let now = now_ms();
        let w = Watch {
            out: link.sender().unwrap(), rx: link.subscribe(), path: path.display().to_string(), ids: Ids::next(), timeout: REPLY_TIMEOUT,
            t0: now - 16_000.0, end_ms: now - 15_500.0, cancel: cancel.clone(), late: Arc::default(), late_before: 0,
        };
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(50)); c.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        let cancelled_at = Mutex::new(None);
        let file_at_cancel = Mutex::new(None);
        watch(w, |e| if matches!(e, BounceEvent::Cancelled) {
            *cancelled_at.lock().unwrap() = Some(t.elapsed());
            *file_at_cancel.lock().unwrap() = Some(path.exists());
        });
        let took = t.elapsed();
        let at = cancelled_at.into_inner().unwrap().expect("no Cancelled");
        assert!(at < Duration::from_millis(150), "Cancelled only after {at:?}");
        assert!(took >= Duration::from_millis(290), "cleanup didn't wait for the close to be confirmed ({took:?})");
        let frees = log.lock().unwrap().iter().filter(|(a, _)| a == "/b_free").count();
        assert_eq!(frees, 1, "an extra, untimed /b_free could overtake the timed close");
        assert!(!path.exists(), "the cancelled file is still there");
    }

    #[test]
    fn cancel_while_preparing_leaves_no_file_behind() {
        // A slow scsynth creates the file 400 ms after /b_write; Cancel at 100 ms.
        let path = std::env::temp_dir().join(format!("sonicx-cancel-open-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let (link, log) = recording(&[("/b_alloc", 0), ("/b_write", 400), ("/b_close", 0), ("/b_free", 0)]);
        let seq = Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {})));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(100)); c.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        let cancelled_at = Mutex::new(None);
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, snap, cancel, REPLY_TIMEOUT,
            &|e| if matches!(e, BounceEvent::Cancelled) { *cancelled_at.lock().unwrap() = Some(t.elapsed()); });
        assert_eq!(r.err(), Some(Stop::Cancelled(Pending::Write)));
        let at = cancelled_at.into_inner().unwrap().expect("no Cancelled");
        assert!(at < Duration::from_millis(200), "Cancelled only after {at:?}");
        std::thread::sleep(Duration::from_millis(600)); // past the fake's /b_write: the file would exist now
        assert!(!path.exists(), "an empty WAV was left behind");
        assert!(arrived(&log, "/b_free").is_some_and(|f| f >= 400), "buffer freed before the write was done: {:?}", log.lock().unwrap());
    }

    /// An existing file the user chose to overwrite (distinct content, fresh path per test).
    fn existing_file(name: &str) -> (std::path::PathBuf, Vec<u8>) {
        let path = std::env::temp_dir().join(format!("sonicx-{name}-{}.wav", std::process::id()));
        let content = format!("the user's old take: {name}").into_bytes();
        std::fs::write(&path, &content).unwrap();
        (path, content)
    }

    fn demo() -> Snapshot { serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap() }

    #[test]
    fn cancel_before_the_file_is_opened_keeps_an_existing_file() {
        // scsynth confirms /b_alloc after 300 ms; Cancel at 50 ms — /b_write was never sent.
        let (path, before) = existing_file("keep-alloc");
        let (link, log) = recording(&[("/b_alloc", 300), ("/b_free", 0)]);
        let seq = Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {})));
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(50)); c.store(true, Ordering::SeqCst); });
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, demo(), cancel, REPLY_TIMEOUT, &|_| {});
        assert!(matches!(r, Err(Stop::Cancelled(_))), "got {:?}", r.err());
        assert_eq!(std::fs::read(&path).ok(), Some(before), "the user's existing file was deleted or changed");
        assert!(arrived(&log, "/b_free").is_some(), "buffer not freed");
    }

    #[test]
    fn cancel_when_scsynth_could_not_open_the_file_keeps_it() {
        // /b_write fails (scsynth can't open the path); the user had pressed Cancel meanwhile.
        let (path, before) = existing_file("keep-fail");
        let (link, log) = recording_with(&[("/b_alloc", 200), ("/b_free", 0), ("/b_close", 0)], &["/b_write"]);
        let seq = Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {})));
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(100)); c.store(true, Ordering::SeqCst); });
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, demo(), cancel, REPLY_TIMEOUT, &|_| {});
        assert!(r.is_err());
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(std::fs::read(&path).ok(), Some(before), "a file scsynth never opened was deleted");
        assert!(arrived(&log, "/b_free").is_some(), "buffer not freed");
    }

    #[test]
    fn a_failed_start_after_opening_closes_and_frees_and_removes_the_empty_file() {
        // The file is open (scsynth created it), then the engine is gone before playback starts.
        let path = std::env::temp_dir().join(format!("sonicx-failed-start-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let (link, log) = recording(&[("/b_alloc", 0), ("/b_write", 200), ("/b_close", 0), ("/b_free", 0)]);
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let s2 = seq.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(100)); s2.lock().unwrap().take(); });
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, demo(), Arc::default(), REPLY_TIMEOUT, &|_| {});
        assert_eq!(r.err(), Some(Stop::Failed("engine not running".into())));
        let log_now = log.lock().unwrap().clone();
        assert!(arrived(&log, "/b_close").is_some() && arrived(&log, "/b_free").is_some(), "file left open / buffer not freed: {log_now:?}");
        assert!(!path.exists(), "the empty file of the failed bounce is still there");
    }

    #[test]
    fn a_write_that_times_out_queues_close_and_free_and_keeps_an_existing_file() {
        // scsynth never confirms /b_write (stalled): Error after the timeout; whether it opened the
        // file is unknown, so the user's existing file must stay; the buffer is still released.
        let (path, before) = existing_file("keep-timeout");
        let (link, log) = recording(&[("/b_alloc", 0), ("/b_free", 0)]);
        let seq = Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {})));
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, demo(), Arc::default(),
            Duration::from_millis(200), &|_| {});
        assert!(matches!(&r, Err(Stop::Failed(e)) if e.contains("no reply")), "got {:?}", r.err());
        assert_eq!(std::fs::read(&path).ok(), Some(before), "the user's existing file was deleted or changed");
        let log_now = log.lock().unwrap().clone();
        assert!(arrived(&log, "/b_close").is_some() && arrived(&log, "/b_free").is_some(), "close/free not queued: {log_now:?}");
    }

    #[test]
    fn ids_stay_reserved_until_scsynth_confirmed_the_buffer_is_free() {
        static POOL: IdPool = IdPool::new();
        let a = POOL.take().unwrap();
        let b = POOL.take().unwrap();
        assert!(a.buf != b.buf && a.rec != b.rec && a.mon != b.mon, "{a:?} / {b:?}");
        for ids in [a, b] {
            assert!((4000..4016).contains(&ids.buf) && (199_950..199_982).contains(&ids.rec) && (199_950..199_982).contains(&ids.mon));
            assert_ne!(ids.rec, ids.mon);
        }
        // a stalled scsynth never confirms: after 16 unconfirmed bounces there is nothing left
        let rest: Vec<Ids> = (2..POOL_SIZE).map(|_| POOL.take().unwrap()).collect();
        assert!(POOL.take().is_none(), "handed out ids whose buffer may still have queued commands");
        a.release(); // scsynth confirmed a's /b_free
        assert_eq!(POOL.take().map(|i| i.buf), Some(a.buf));
        let _ = (b, rest);
    }

    #[test]
    fn the_slot_stays_taken_until_the_cancelled_bounce_has_cleaned_up() {
        // scsynth confirms /b_alloc only after 300 ms; Cancel at 50 ms.
        let (link, _) = recording(&[("/b_alloc", 300), ("/b_free", 0)]);
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let slot = Arc::new(Slot::default());
        let (tx, events) = std::sync::mpsc::channel();
        let s2 = slot.clone();
        let mut flag = None;
        slot.launch(|cancel| {
            flag = Some(cancel.clone());
            spawn(link.sender().unwrap(), link.subscribe(), Ids::next(), seq, Arc::default(), "/tmp/slot.wav".into(), 0.0, 2.0, snap, cancel,
                move |e| { let _ = tx.send(e); }, move || s2.free())
        }).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        flag.unwrap().store(true, Ordering::SeqCst); // what Slot::cancel does (independent of the slot's state)
        assert!(matches!(events.recv_timeout(Duration::from_secs(1)), Ok(BounceEvent::Cancelled)));
        let busy = slot.launch(|_| Ok(()));
        assert!(matches!(&busy, Err(e) if e.contains("still closing")), "new bounce during the cleanup: {busy:?}");
        std::thread::sleep(Duration::from_millis(500)); // cleanup done
        assert!(slot.launch(|_| Ok(())).is_ok(), "slot still taken after the cleanup");
    }

    #[test]
    fn starting_a_bounce_returns_at_once_while_scsynth_is_slow() {
        // scsynth doesn't answer /b_alloc yet: the UI's start call must not wait for it.
        let link = answering(&[]);
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let (tx, events) = std::sync::mpsc::channel();
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(500)); c.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        spawn(link.sender().unwrap(), link.subscribe(), Ids::next(), seq, Arc::default(), "/tmp/slow.wav".into(), 0.0, 2.0, snap, cancel,
            move |e| { let _ = tx.send(e); }, || {}).unwrap();
        assert!(t.elapsed() < Duration::from_millis(100), "start blocked for {:?}", t.elapsed());
        let e = events.recv_timeout(Duration::from_secs(2)).expect("no event after cancel");
        assert!(matches!(e, BounceEvent::Cancelled), "got {e:?}");
    }

    #[test]
    fn a_failed_start_frees_the_slot_for_the_next_bounce() {
        let slot = Slot::default();
        assert_eq!(slot.launch(|_| Err("engine not running".into())), Err("engine not running".into()));
        assert!(slot.launch(|_| Ok(())).is_ok(), "slot still taken after a failed start");
    }

    #[test]
    fn one_bounce_at_a_time_until_it_ends() {
        let slot = Slot::default();
        slot.launch(|_| Ok(())).unwrap();
        assert_eq!(slot.launch(|_| Ok(())), Err("a bounce is already running".into()));
        slot.free(); // the bounce thread ended
        assert!(slot.launch(|_| Ok(())).is_ok());
    }

    #[test]
    fn the_slot_says_why_a_new_bounce_must_wait() {
        let slot = Slot::default();
        assert_eq!(slot.busy(), None);
        slot.launch(|_| Ok(())).unwrap();
        assert_eq!(slot.busy().as_deref(), Some("a bounce is already running"));
        slot.cancel();
        assert!(slot.busy().is_some_and(|w| w.contains("still closing")));
        slot.free();
        assert_eq!(slot.busy(), None);
    }

    #[test]
    fn cancel_reaches_the_bounce_and_never_waits_for_its_start() {
        let slot = Slot::default();
        let mut flag = None;
        // Cancel from inside launch: would deadlock if the slot's lock were held meanwhile.
        slot.launch(|c| { slot.cancel(); flag = Some(c); Ok(()) }).unwrap();
        assert!(flag.unwrap().load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_reply_for_another_buffer_does_not_confirm_this_close() {
        // A stalled, abandoned bounce's /done /b_free arrives first; ours 300 ms later.
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            let Ok((n, from)) = server.recv_from(&mut buf) else { return };
            let ours = bufnum_in(&buf[..n], "/b_free");
            for (delay, b) in [(0, ours + 1_000), (300, ours)] {
                std::thread::sleep(Duration::from_millis(delay));
                let done = msg("/done", vec![OscType::String("/b_free".into()), OscType::Int(b)]);
                let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
            }
        });
        let link = super::super::osc::OscLink::connect(port, |_| {}).unwrap();
        let t = Instant::now();
        let r = close_file(&link.sender().unwrap(), &link.subscribe(), Ids::next(), None, REPLY_TIMEOUT, &AtomicBool::new(false));
        assert!(r.is_ok());
        assert!(t.elapsed() >= Duration::from_millis(250), "took another buffer's /done as ours after {:?}", t.elapsed());
    }

    /// A fake scsynth that confirms every buffer command (with its bufnum) at once and logs each
    /// packet as (addresses, timetag in unix ms; None = immediately).
    #[allow(clippy::type_complexity)]
    fn timetag_log(write_delay_ms: u64) -> (super::super::osc::OscLink, Arc<Mutex<Vec<(Vec<String>, Option<f64>)>>>) {
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok((n, from)) = server.recv_from(&mut buf) {
                let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
                let (msgs, at) = match packet {
                    rosc::OscPacket::Bundle(b) => {
                        let t = b.timetag;
                        let at = (t.seconds != 0 || t.fractional != 1)
                            .then(|| (t.seconds as f64 - 2_208_988_800.0) * 1000.0 + t.fractional as f64 / 4_294_967_296.0 * 1000.0);
                        (b.content, at)
                    }
                    m => (vec![m], None),
                };
                let msgs: Vec<OscMessage> = msgs.into_iter().filter_map(|p| match p { rosc::OscPacket::Message(m) => Some(m), _ => None }).collect();
                seen.lock().unwrap().push((msgs.iter().map(|m| m.addr.clone()).collect(), at));
                for m in msgs.iter().filter(|m| m.addr.starts_with("/b_")) {
                    let done = msg("/done", vec![OscType::String(m.addr.clone()), m.args.first().cloned().unwrap_or(OscType::Int(-1))]);
                    let (out, delay) = (server.try_clone().unwrap(), if m.addr == "/b_write" { write_delay_ms } else { 0 });
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(delay));
                        let _ = out.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
                    });
                }
            }
        });
        (super::super::osc::OscLink::connect(port, |_| {}).unwrap(), log)
    }

    /// The timetag of the first logged packet holding `addr` (None = sent for "immediately").
    fn sent_at(log: &Mutex<Vec<(Vec<String>, Option<f64>)>>, addr: &str) -> Option<Option<f64>> {
        log.lock().unwrap().iter().find(|(a, _)| a.iter().any(|x| x == addr)).map(|(_, at)| *at)
    }

    #[test]
    fn a_failed_start_cleans_up_only_after_the_recorder_would_start() {
        // /b_write is confirmed after 100 ms; the engine is gone at 30 ms, so `play` fails right
        // after the recorder's /s_new (timed at t0) went out. The cleanup's /n_free must not run
        // before t0, or the recorder starts afterwards and never stops.
        let (link, log) = timetag_log(100);
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let s2 = seq.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(30)); s2.lock().unwrap().take(); });
        let path = std::env::temp_dir().join(format!("sonicx-t0-{}.wav", std::process::id()));
        let r = start(link.sender().unwrap(), link.subscribe(), Ids::next(), &seq, Arc::default(), path.display().to_string(), 0.0, 2.0, demo(), Arc::default(), REPLY_TIMEOUT, &|_| {});
        assert_eq!(r.err(), Some(Stop::Failed("engine not running".into())));
        let t0 = sent_at(&log, "/s_new").expect("recorder never started").expect("recorder start not timed");
        let cleanup = sent_at(&log, "/n_free").expect("no cleanup sent");
        assert!(cleanup.is_some_and(|c| c >= t0), "cleanup timed {cleanup:?}, the recorder starts at {t0}");
    }

    #[test]
    fn cancel_right_after_the_start_stops_the_recorder_after_it_starts() {
        // Cancel 20 ms in, before t0 (now + 150 ms): the close must be timed after the recorder's start.
        let (link, log) = timetag_log(0);
        let path = super::super::wav::tests::write_wav("cancel-early.wav", 44_100, false);
        let cancel = Arc::new(AtomicBool::new(false));
        let t0 = now_ms() + LEAD_MS;
        let w = Watch {
            out: link.sender().unwrap(), rx: link.subscribe(), path: path.display().to_string(), ids: Ids::next(), timeout: REPLY_TIMEOUT,
            t0, end_ms: t0 + 2_000.0, cancel: cancel.clone(), late: Arc::default(), late_before: 0,
        };
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(20)); c.store(true, Ordering::SeqCst); });
        watch(w, |_| {});
        let at = sent_at(&log, "/n_free").expect("no close sent");
        assert!(at.is_some_and(|a| a >= t0), "close timed {at:?}, the recorder starts at {t0}");
    }

    #[test]
    fn a_confirmed_close_returns_the_ids_and_a_timeout_keeps_them() {
        static POOL: IdPool = IdPool::new();
        let confirmed = POOL.take().unwrap();
        let link = slow_server(Some(0));
        assert!(close_file(&link.sender().unwrap(), &link.subscribe(), confirmed, None, REPLY_TIMEOUT, &AtomicBool::new(false)).is_ok());
        let stalled = POOL.take().unwrap();
        assert_eq!(stalled.buf, confirmed.buf, "a confirmed close didn't return its ids");
        let silent = slow_server(None);
        assert!(close_file(&silent.sender().unwrap(), &silent.subscribe(), stalled, None, Duration::from_millis(200), &AtomicBool::new(false)).is_err());
        assert_ne!(POOL.take().map(|i| i.buf), Some(stalled.buf), "ids of an unconfirmed close were handed out again");
    }

    #[test]
    fn cleanup_after_cancel_gives_up_on_a_dead_server_soon() {
        // scsynth never answers anything; Cancel while preparing. The bounce must end (slot free)
        // after the short cleanup timeout, not after the 30 s reply timeout twice over.
        let link = answering(&[]);
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let cancel = Arc::new(AtomicBool::new(false));
        let (done_tx, done) = std::sync::mpsc::channel();
        spawn(link.sender().unwrap(), link.subscribe(), Ids::next(), seq, Arc::default(), "/tmp/dead.wav".into(), 0.0, 2.0, demo(), cancel.clone(),
            |_| {}, move || { let _ = done_tx.send(()); }).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        cancel.store(true, Ordering::SeqCst);
        let t = Instant::now();
        assert!(done.recv_timeout(Duration::from_secs(3)).is_ok(), "bounce still cleaning up after {:?}", t.elapsed());
    }

    #[test]
    fn a_slow_server_closing_the_file_is_not_a_failure() {
        // Under CPU load scsynth confirmed /b_close after > 5 s; the file was fine.
        let link = slow_server(Some(6_000));
        let r = close_file(&link.sender().unwrap(), &link.subscribe(), Ids::next(), None, REPLY_TIMEOUT, &AtomicBool::new(false));
        assert!(r.is_ok(), "close confirmed after 6 s, but: {r:?}");
    }

    #[test]
    fn a_server_that_never_closes_the_file_is_an_error() {
        let link = slow_server(None);
        let r = close_file(&link.sender().unwrap(), &link.subscribe(), Ids::next(), None, Duration::from_millis(300), &AtomicBool::new(false));
        assert!(matches!(r, Err(Wait::Timeout(e)) if e.contains("no reply")));
    }

    /// Run `watch` on a bounce that started 16 s ago (0.5 s song, so the 15 s tail cap ends it at
    /// once) over a synthetic file of `file_s` seconds. Returns (bounce seconds, lost_seconds, file seconds after).
    fn watch_file(name: &str, file_s: u32) -> (f64, f64, f64) {
        let path = super::super::wav::tests::write_wav(name, file_s * 44_100, false);
        let Some(BounceEvent::Done { seconds, lost_seconds, .. }) = watch_path(&path) else { panic!("not done") };
        (seconds, lost_seconds, super::super::wav::info(&path).unwrap().frames() as f64 / 44_100.0)
    }

    /// The final event of `watch` on `path` (bounce as in `watch_file`, server confirms the close).
    fn watch_path(path: &std::path::Path) -> Option<BounceEvent> {
        let link = slow_server(Some(0));
        let now = now_ms();
        let w = Watch {
            out: link.sender().unwrap(), rx: link.subscribe(), path: path.display().to_string(), ids: Ids::next(), timeout: REPLY_TIMEOUT,
            t0: now - 16_000.0, end_ms: now - 15_500.0,
            cancel: Arc::default(), late: Arc::default(), late_before: 0,
        };
        let events = Mutex::new(Vec::new());
        watch(w, |e| events.lock().unwrap().push(e));
        events.into_inner().unwrap().into_iter().find(|e| !matches!(e, BounceEvent::Progress { .. }))
    }

    #[test]
    fn a_file_that_cannot_be_measured_is_still_a_finished_bounce() {
        // scsynth closed the file fine, but the app can't read it as a WAV (odd header, no access):
        // the bounce did happen, so report Done (without lost-audio info), not Error.
        let path = std::env::temp_dir().join(format!("sonicx-odd-{}.wav", std::process::id()));
        std::fs::write(&path, b"not a wav header").unwrap();
        let e = watch_path(&path);
        assert!(matches!(e, Some(BounceEvent::Done { lost_seconds, .. }) if lost_seconds == 0.0), "got {e:?}");
    }

    #[test]
    fn watch_cuts_what_a_lagging_server_recorded_after_the_end() {
        // scsynth was late to stop recording: the file holds 20 s for a 16 s bounce.
        let (seconds, lost, file_s) = watch_file("lagged.wav", 20);
        assert!((file_s - seconds).abs() < 0.01, "file {file_s:.3} s, bounce {seconds:.3} s");
        assert_eq!(lost, 0.0, "nothing was lost");
    }

    #[test]
    fn watch_reports_audio_lost_to_skipped_callbacks() {
        // CoreAudio skipped callbacks: only 14 s of audio for a 16 s bounce.
        let (seconds, lost, _) = watch_file("short.wav", 14);
        assert!((lost - (seconds - 14.0)).abs() < 0.01, "lost {lost:.3} s, expected {:.3} s", seconds - 14.0);
    }

    #[test]
    fn clock_drift_on_a_long_bounce_is_not_lost_audio() {
        // An interface running 100 ppm slow: a clean 10-minute bounce is 60 ms short.
        assert_eq!(reported_lost(600.0, 600.0 - 0.06), 0.0);
        // A real dropout is still reported, short or long.
        assert!((reported_lost(600.0, 599.0) - 1.0).abs() < 1e-9);
        assert!((reported_lost(16.0, 15.9) - 0.1).abs() < 1e-9);
        assert_eq!(reported_lost(16.0, 16.0 - 0.02), 0.0);
    }

    #[test]
    fn bounce_snapshot_plays_the_range_once_without_click() {
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo-metronome.snapshot.json")).unwrap();
        assert!(snap.metronome.is_some() && snap.cycle.is_some());
        let b = bounce_snapshot(snap, 3.0);
        assert!(b.metronome.is_none());
        assert!(b.cycle.is_none());
        assert_eq!(b.length_bars, 3.0);
    }
}
