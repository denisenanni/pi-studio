//! Realtime bounce: record the master output (bus 0) to a WAV file while the sequencer plays the
//! song once. The recorder (`sonic-pi-recorder`: In → DiskOut) and a level monitor sit at the tail
//! of the root group, after the master, and start at exactly the moment the first bar sounds.
//! After the last bar, recording continues until the output has been silent for a moment, so
//! reverb and echo tails ring out. scsynth `late` warnings during the run are counted, because in
//! realtime a dropout ends up in the file.
//!
//! scsynth is the only source of truth for the buffer (see `buffers.rs`): a bounce reserves ids,
//! sends commands and waits for the registry; it never frees ids or deletes files on a guess. It
//! records into a temp file next to the target and renames it over the target only when the
//! bounce finished — the user's file is never touched otherwise.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rosc::{OscMessage, OscType};
use serde::Serialize;

use super::buffers::{BufState, Ids, Registry, Wait, DEAD_MESSAGE};
use super::osc::{msg, OscSender};
use super::sequencer::{now_ms, Sequencer, Snapshot};

const DISK_FRAMES: i32 = 65_536;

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
/// the file was fine); only a dead server takes this long.
/// It is longer than `buffers::DEAD_AFTER` (60 s): a silent scsynth must be found dead (and
/// bounces refused) before a wait gives up with a plain "no reply".
pub const REPLY_TIMEOUT: Duration = Duration::from_secs(90);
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

/// The temp file a bounce records into: hidden, next to `target` (same file system, so the final
/// rename is atomic), unique per bounce (an abandoned one's file may only go much later).
pub fn temp_path(target: &str) -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let t = Path::new(target);
    let dir = t.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = t.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "bounce.wav".into());
    dir.join(format!(".{name}.pistudio-bounce-{}-{}.wav", std::process::id(), N.fetch_add(1, Ordering::SeqCst)))
}

/// Everything one bounce talks to scsynth with.
pub struct Job {
    pub out: OscSender,
    /// Every OSC message (the level monitor's replies).
    pub rx: Receiver<OscMessage>,
    pub reg: Arc<Registry>,
    pub ids: Ids,
    /// The user's file; replaced only when the bounce finished.
    pub target: String,
    /// Where scsynth records.
    pub temp: PathBuf,
    pub cancel: Arc<AtomicBool>,
    pub late: Arc<AtomicU32>,
    /// How long to wait for scsynth before the bounce reports an error (ids stay reserved).
    pub timeout: Duration,
}

impl Job {
    fn wait(&self, target: BufState) -> Result<(), Wait> {
        let probe = || { let _ = self.out.send_bundle(vec![msg("/status", vec![])], None); };
        self.reg.wait(self.ids, target, self.timeout, &self.cancel, &probe)
    }

    /// Give up: if scsynth holds the buffer, queue (FIFO behind whatever is pending) stopping the
    /// synths, closing the file and freeing the buffer — at `at`, never before the recorder's start.
    /// The registry frees the ids and deletes the temp file when scsynth confirms the free.
    fn abandon(&self, at: Option<f64>, stop_synths: bool) {
        if self.reg.state(self.ids) != BufState::Free {
            let mut msgs = Vec::new();
            if stop_synths {
                msgs.push(msg("/n_free", vec![OscType::Int(self.ids.rec)]));
                msgs.push(msg("/n_free", vec![OscType::Int(self.ids.mon)]));
            }
            msgs.push(msg("/b_close", vec![OscType::Int(self.ids.buf)]));
            msgs.push(msg("/b_free", vec![OscType::Int(self.ids.buf)]));
            let _ = self.out.send_bundle(msgs, at);
            self.reg.sent_free(self.ids);
        }
        self.reg.abandon(self.ids);
    }
}

/// What a failed wait tells the user.
fn wait_message(w: Wait, what: &str) -> BounceEvent {
    match w {
        Wait::Cancelled => BounceEvent::Cancelled,
        Wait::Dead => BounceEvent::Error { message: DEAD_MESSAGE.into() },
        Wait::Fail(e) | Wait::Timeout(e) => BounceEvent::Error { message: format!("{what}: {e}") },
    }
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

/// Start a bounce of bars `from_bar..to_bar`: stop playback, open the temp file, start the
/// recorder at `t0` (= now + `LEAD_MS`) and play the song once from there. Run `watch` on the
/// result. An early exit gives up the buffer (`Job::abandon`) and returns the final event.
pub fn start(j: Job, seq: &Mutex<Option<Sequencer>>, from_bar: f64, to_bar: f64, snapshot: Snapshot) -> Result<Watch, BounceEvent> {
    let snapshot = bounce_snapshot(snapshot, to_bar);
    let bar_ms = snapshot.beats_per_bar * 60_000.0 / snapshot.bpm.max(1.0);
    let not_running = || BounceEvent::Error { message: "engine not running".into() };
    // Lock the sequencer only for stop / play: opening the file waits for scsynth (seconds when it
    // is slow), and Stop, MIDI and quit need the sequencer meanwhile.
    // (each guard is a temporary, released at the end of its statement).
    if seq.lock().unwrap().as_ref().map(|s| s.stop()).is_none() {
        j.reg.unreserve(j.ids); // nothing was sent: no free will ever be confirmed
        return Err(not_running());
    }
    let send = |m: OscMessage| j.out.send_bundle(vec![m], None).map_err(Wait::Fail);
    let opened = send(msg("/b_alloc", vec![OscType::Int(j.ids.buf), OscType::Int(DISK_FRAMES), OscType::Int(2)]))
        .and_then(|()| j.wait(BufState::Allocated))
        .and_then(|()| send(msg("/b_write", vec![
            OscType::Int(j.ids.buf), OscType::String(j.temp.display().to_string()), OscType::String("wav".into()),
            OscType::String("int24".into()), OscType::Int(0), OscType::Int(0), OscType::Int(1),
        ])))
        .and_then(|()| j.wait(BufState::Open));
    if let Err(w) = opened {
        j.abandon(None, false);
        return Err(wait_message(w, &format!("cannot write {}", j.target)));
    }
    let late_before = j.late.load(Ordering::SeqCst);
    let t0 = now_ms() + LEAD_MS;
    let played = start_recorder(&j.out, j.ids, t0).and_then(|()| {
        seq.lock().unwrap().as_ref().ok_or_else(|| "engine not running".to_string())?.play(from_bar, 0.0, snapshot, Some(t0));
        Ok(())
    });
    if let Err(e) = played {
        // The recorder's /s_new is timed at t0: clean up only after it, or it starts afterwards.
        j.abandon(not_before_start(t0), true);
        return Err(BounceEvent::Error { message: e });
    }
    Ok(Watch { end_ms: t0 + (to_bar - from_bar).max(0.0) * bar_ms, t0, late_before, job: j })
}

/// The one bounce that may run at a time, and its cancel flag.
#[derive(Default)]
pub struct Slot(Mutex<Option<Arc<AtomicBool>>>);

impl Slot {
    /// Reserve the slot (error if a bounce runs), then call `launch` with the new cancel flag —
    /// without holding the lock, so Cancel never waits. If `launch` fails, nothing runs: free the
    /// slot again. On success it stays taken until `free` (the bounce thread has ended).
    pub fn launch(&self, launch: impl FnOnce(Arc<AtomicBool>) -> Result<(), String>) -> Result<(), String> {
        let cancel = {
            let mut active = self.held();
            if active.is_some() {
                return Err("a bounce is already running".into());
            }
            let cancel = Arc::new(AtomicBool::new(false));
            *active = Some(cancel.clone());
            cancel
        };
        let r = launch(cancel.clone());
        if r.is_err() {
            self.free_if(&cancel); // only if still ours: launch may have abandoned us and taken over
        }
        r
    }
    /// Free whatever holds the slot. Tests only: the code frees with `free_if`, which never frees a
    /// slot another bounce has taken over.
    #[cfg(test)]
    pub fn free(&self) {
        self.held().take();
    }
    /// Free the slot only if `cancel` is still the bounce that holds it. Says whether it did: a
    /// bounce that was abandoned (no longer its own) then reports nothing.
    pub fn free_if(&self, cancel: &Arc<AtomicBool>) -> bool {
        let mut active = self.held();
        if self.holds_locked(&active, cancel) {
            *active = None;
            return true;
        }
        false
    }
    /// The slot's state. A thread that panicked while holding the lock must not stop the others:
    /// the state is a plain Option, so it is read as it is.
    fn held(&self) -> std::sync::MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Whether `cancel` is still the bounce that holds the slot.
    pub fn holds(&self, cancel: &Arc<AtomicBool>) -> bool {
        self.holds_locked(&self.held(), cancel)
    }
    fn holds_locked(&self, active: &Option<Arc<AtomicBool>>, cancel: &Arc<AtomicBool>) -> bool {
        active.as_ref().is_some_and(|held| Arc::ptr_eq(held, cancel))
    }
    /// Give up the bounce for a restart of a dead engine: stop it and free the slot at once. Its
    /// thread ends on its own (its replies can no longer come).
    /// Give up the bounce that holds the slot (if any): stop it and free the slot. Returns how the
    /// UI should hear it end: `Cancelled` if the user had already cancelled it, else the restart as
    /// the reason.
    pub fn abandon(&self) -> Option<BounceEvent> {
        let held = self.held().take()?;
        let was_cancelled = held.swap(true, Ordering::SeqCst);
        Some(if was_cancelled {
            BounceEvent::Cancelled
        } else {
            BounceEvent::Error { message: RESTARTED_MESSAGE.into() }
        })
    }
    /// Why a new bounce can't start now (asked before the save dialog), or `None`.
    pub fn busy(&self) -> Option<String> {
        self.held().as_ref().map(|_| "a bounce is already running".into())
    }
    pub fn cancel(&self) {
        if let Some(flag) = self.held().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// Reserve the slot and a buffer, then `run` the bounce with them. If `run` fails, nothing was
/// sent to scsynth: give both back.
pub fn launch(
    slot: &Slot, reg: &Registry, target: &str,
    run: impl FnOnce(Arc<AtomicBool>, Ids, PathBuf) -> Result<(), String>,
) -> Result<(), String> {
    slot.launch(|cancel| {
        let temp = temp_path(target);
        let ids = reg.reserve(temp.clone())?;
        run(cancel, ids, temp).inspect_err(|_| reg.unreserve(ids))
    })
}

/// Why a bounce given up by a restart ended (the UI shows it as a failure).
pub const RESTARTED_MESSAGE: &str = "the audio engine was restarted";

/// Who still owns a bounce's slot: `held` says whether it does, `finished` frees it (and says
/// whether it was still ours to free).
pub struct Ownership {
    pub held: Box<dyn Fn() -> bool + Send>,
    pub finished: Box<dyn FnOnce() -> bool + Send>,
}

/// Run a whole bounce on its own thread: open the file, play, watch the tail, close, rename.
/// Returns at once — scsynth can take seconds to answer, and the caller (the UI) must not wait
/// for it. Progress arrives through `emit`; at the end `finished` runs first (the slot is free
/// again) and then the final event — so the UI never hears "done" while the slot is still taken.
/// A bounce that was given up (no longer held) reports nothing more.
pub fn spawn(
    j: Job, seq: Arc<Mutex<Option<Sequencer>>>, from_bar: f64, to_bar: f64, snapshot: Snapshot,
    emit: impl Fn(BounceEvent) + Send + 'static, owner: Ownership,
) -> Result<(), String> {
    std::thread::Builder::new()
        .name("pistudio-bounce".into())
        .spawn(move || {
            // A bounce given up by a restart (no longer held) says nothing more: the restart has
            // already closed it for the UI, and a late event would hit a bounce started after it.
            let Ownership { held, finished } = owner;
            let last = match start(j, &seq, from_bar, to_bar, snapshot) {
                Ok(w) => watch(w, |e| if held() { emit(e) }),
                Err(e) => e,
            };
            // Free the slot first, so the UI never hears the end while the slot is still taken.
            if finished() {
                emit(last);
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub struct Watch {
    pub job: Job,
    pub t0: f64,
    pub end_ms: f64,
    pub late_before: u32,
}

/// Tracks levels until the tail has rung out (or Cancel), stops the recorder on an exact sample,
/// waits for scsynth to confirm the close, then trims the temp file and renames it over the
/// target. Returns the final event.
pub fn watch(w: Watch, emit: impl Fn(BounceEvent)) -> BounceEvent {
    let j = &w.job;
    let total = (w.end_ms - w.t0) / 1000.0;
    let mut peak: f32 = 0.0;
    let mut tail = TailDetector::new(w.end_ms);
    let mut last_progress = 0.0;
    let mut cancelled = false;
    loop {
        if j.cancel.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        if let Ok(m) = j.rx.recv_timeout(Duration::from_millis(50))
            && m.addr == "/sonic-pi/amp"
            && let [OscType::Int(node), _, OscType::Float(l), OscType::Float(r), ..] = m.args.as_slice()
            && *node == j.ids.mon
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
    if cancelled {
        // Stop at once — but not before the recorder's own start (timed at t0).
        j.abandon(not_before_start(w.t0), true);
        return BounceEvent::Cancelled;
    }
    // Stop on an exact sample a moment from now. Timetagged, the stop lands there in audio time
    // even when scsynth processes commands late, so the file can't be padded by a lag and a short
    // file means lost audio. The buffer is freed in the same bundle (an untimed /b_free could
    // overtake the close).
    let stop_at = now_ms() + STOP_LEAD_MS;
    let seconds = (stop_at - w.t0) / 1000.0;
    let _ = j.out.send_bundle(vec![
        msg("/n_free", vec![OscType::Int(j.ids.rec)]),
        msg("/n_free", vec![OscType::Int(j.ids.mon)]),
        msg("/b_close", vec![OscType::Int(j.ids.buf)]),
        msg("/b_free", vec![OscType::Int(j.ids.buf)]),
    ], Some(stop_at));
    j.reg.sent_free(j.ids);
    if let Err(e) = j.wait(BufState::Free) {
        // Cancelled, dead or no answer: the registry deletes the temp file once scsynth confirms.
        j.reg.abandon(j.ids);
        return wait_message(e, "scsynth didn't confirm closing the file");
    }
    // scsynth closed and freed it: the temp file is complete and ours.
    if j.cancel.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&j.temp);
        return BounceEvent::Cancelled;
    }
    // Cut the file to the length decided here (song + tail); a file shorter than the bounce lost
    // audio (CoreAudio skipped callbacks — `late` can't see that), so report it. If it can't be
    // trimmed or measured it still plays: Done, without lost-audio info.
    let lost_seconds = finish(&j.temp, seconds).unwrap_or_else(|e| {
        println!("[bounce] {}: not trimmed / measured: {e}", j.temp.display());
        0.0
    });
    if let Err(e) = std::fs::rename(&j.temp, &j.target) {
        // The target can't be replaced (locked, a folder, …): never throw the recording away —
        // keep it under a visible name next to it and say where.
        let t = Path::new(&j.target);
        let stem = t.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "bounce".into());
        let kept = t.with_file_name(format!("{stem} (bounce).wav"));
        let at = if std::fs::rename(&j.temp, &kept).is_ok() { kept } else { j.temp.clone() };
        return BounceEvent::Error { message: format!("cannot save {}: {e} — the recording is in {}", j.target, at.display()) };
    }
    BounceEvent::Done {
        path: j.target.clone(),
        seconds,
        late: j.late.load(Ordering::SeqCst).saturating_sub(w.late_before),
        peak,
        lost_seconds,
    }
}

/// Trim the closed temp file to `seconds` and measure what's missing.
fn finish(path: &Path, seconds: f64) -> Result<f64, String> {
    let rate = super::wav::info(path)?.sample_rate;
    super::wav::trim(path, (seconds * rate as f64).round() as u64)?;
    let file_s = super::wav::info(path)?.frames() as f64 / rate as f64;
    Ok(reported_lost(seconds, file_s))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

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

    // ── Against a fake scsynth ──────────────────────────────────────────────────────────────────

    type Log = Arc<Mutex<Vec<(Vec<String>, Option<f64>, u128)>>>;

    /// A fake scsynth. Like the real one it answers `/status` at once and handles buffer commands
    /// **in order** on one worker (scsynth's non-realtime thread): each `/done <cmd> <buf>` after
    /// its delay, `/fail` for `fails`, and `never` stalls that command and everything queued behind
    /// it. It creates the file when it confirms `/b_write`. Logs every packet: addresses, timetag
    /// (unix ms; None = immediately), arrival (ms since start).
    struct Fake { delays: Vec<(&'static str, u64)>, fails: Vec<&'static str>, never: Vec<&'static str>, silent: bool, twice: Vec<&'static str> }

    impl Fake {
        fn new() -> Self { Fake { delays: vec![], fails: vec![], never: vec![], silent: false, twice: vec![] } }
        /// Answers this command twice (a duplicate reply).
        fn twice(mut self, cmd: &'static str) -> Self { self.twice.push(cmd); self }
        fn delay(mut self, cmd: &'static str, ms: u64) -> Self { self.delays.push((cmd, ms)); self }
        fn fail(mut self, cmd: &'static str) -> Self { self.fails.push(cmd); self }
        fn never(mut self, cmd: &'static str) -> Self { self.never.push(cmd); self }
        /// Answers nothing at all, not even /status (a dead server).
        fn silent(mut self) -> Self { self.silent = true; self }

        fn start(self) -> (crate::engine::osc::OscLink, Arc<Registry>, Log) {
            let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            let port = server.local_addr().unwrap().port();
            let log: Log = Arc::default();
            let (seen, t_start) = (log.clone(), Instant::now());
            // The in-order worker: (reply, delay, file to create; None reply = stall from here on).
            let (work, queue) = std::sync::mpsc::channel::<(Option<OscMessage>, u64, Option<String>, std::net::SocketAddr)>();
            let worker = server.try_clone().unwrap();
            std::thread::spawn(move || {
                for (reply, delay, file, to) in queue {
                    let Some(r) = reply else { return }; // stalled: nothing behind it ever runs
                    std::thread::sleep(Duration::from_millis(delay));
                    if let Some(f) = file { let _ = std::fs::write(f, b"RIFF"); }
                    let _ = worker.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(r)).unwrap(), to);
                }
            });
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok((n, from)) = server.recv_from(&mut buf) {
                    let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
                    let (content, at) = match packet {
                        rosc::OscPacket::Bundle(b) => {
                            let t = b.timetag;
                            let at = (t.seconds != 0 || t.fractional != 1)
                                .then(|| (t.seconds as f64 - 2_208_988_800.0) * 1000.0 + t.fractional as f64 / 4_294_967_296.0 * 1000.0);
                            (b.content, at)
                        }
                        m => (vec![m], None),
                    };
                    let msgs: Vec<OscMessage> = content.into_iter().filter_map(|p| match p { rosc::OscPacket::Message(m) => Some(m), _ => None }).collect();
                    seen.lock().unwrap().push((msgs.iter().map(|m| m.addr.clone()).collect(), at, t_start.elapsed().as_millis()));
                    if self.silent { continue; }
                    for m in msgs {
                        if m.addr == "/status" {
                            let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(msg("/status.reply", vec![]))).unwrap(), from);
                            continue;
                        }
                        // The level monitor reports (silence) every 50 ms once it runs, as in scsynth.
                        if m.addr == "/s_new"
                            && let [OscType::String(def), OscType::Int(node), ..] = m.args.as_slice()
                            && def == "sonic-pi-amp_stereo_monitor"
                        {
                            let (out, node) = (server.try_clone().unwrap(), *node);
                            std::thread::spawn(move || for _ in 0..400 {
                                let amp = msg("/sonic-pi/amp", vec![OscType::Int(node), OscType::Int(0), OscType::Float(0.0), OscType::Float(0.0)]);
                                let _ = out.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(amp)).unwrap(), from);
                                std::thread::sleep(Duration::from_millis(50));
                            });
                        }
                        if !m.addr.starts_with("/b_") { continue; }
                        if self.never.contains(&m.addr.as_str()) { let _ = work.send((None, 0, None, from)); continue; }
                        let bufnum = m.args.first().cloned().unwrap_or(OscType::Int(-1));
                        if self.fails.contains(&m.addr.as_str()) {
                            let _ = work.send((Some(msg("/fail", vec![OscType::String(m.addr.clone()), OscType::String("refused".into()), bufnum])), 0, None, from));
                            continue;
                        }
                        let delay = self.delays.iter().find(|(c, _)| *c == m.addr).map_or(0, |(_, d)| *d);
                        let file = match (m.addr.as_str(), m.args.get(1)) { ("/b_write", Some(OscType::String(f))) => Some(f.clone()), _ => None };
                        let reply = (Some(msg("/done", vec![OscType::String(m.addr.clone()), bufnum])), delay, file, from);
                        if self.twice.contains(&m.addr.as_str()) { let _ = work.send(reply.clone()); }
                        let _ = work.send(reply);
                    }
                }
            });
            let link = crate::engine::osc::OscLink::connect(port, |_| {}).unwrap();
            // The long-lived listener, as in the app: the only thing that changes buffer state.
            let reg = Arc::new(Registry::quick());
            let (rx, r2) = (link.subscribe(), reg.clone());
            std::thread::spawn(move || for m in rx { r2.on_reply(&m) });
            (link, reg, log)
        }
    }

    /// When `addr` first reached the fake (ms since start), and its timetag. Waits up to 1 s for
    /// it: a packet sent just before may still be on its way.
    fn arrived(log: &Log, addr: &str) -> Option<(u128, Option<f64>)> {
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            let found = log.lock().unwrap().iter().find(|(a, _, _)| a.iter().any(|x| x == addr)).map(|(_, at, t)| (*t, *at));
            if found.is_some() || Instant::now() >= deadline { return found; }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn demo() -> Snapshot { serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap() }

    /// A target path; with `existing`, a file the user chose to overwrite (its bytes returned).
    fn target(name: &str, existing: bool) -> (String, Option<Vec<u8>>) {
        let dir = std::env::temp_dir().join(format!("pistudio-bounce-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("take.wav");
        let old = existing.then(|| { let b = format!("the user's old take ({name})").into_bytes(); std::fs::write(&path, &b).unwrap(); b });
        (path.display().to_string(), old)
    }

    /// Files in the target's folder other than the target (temp files left behind).
    fn leftovers(target: &str) -> Vec<String> {
        let t = Path::new(target);
        std::fs::read_dir(t.parent().unwrap()).unwrap().filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| *n != t.file_name().unwrap().to_string_lossy())
            .collect()
    }

    fn job(link: &crate::engine::osc::OscLink, reg: &Arc<Registry>, target: &str, timeout: Duration) -> Job {
        let temp = temp_path(target);
        Job {
            out: link.sender().unwrap(), rx: link.subscribe(), reg: reg.clone(), ids: reg.reserve(temp.clone()).unwrap(),
            target: target.into(), temp, cancel: Arc::default(), late: Arc::default(), timeout,
        }
    }

    fn seq_for(link: &crate::engine::osc::OscLink) -> Arc<Mutex<Option<Sequencer>>> {
        Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))))
    }

    fn cancel_after(flag: &Arc<AtomicBool>, ms: u64) {
        let f = flag.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(ms)); f.store(true, Ordering::SeqCst); });
    }

    /// A Watch whose song ended long ago (the 15 s tail cap ends it at once), over a temp file of
    /// `file_s` seconds that scsynth "recorded".
    fn finished_watch(j: Job, file_s: u32) -> Watch {
        let temp = super::super::wav::tests::write_wav("rec.wav", file_s * 44_100, false);
        std::fs::rename(&temp, &j.temp).unwrap();
        let now = now_ms();
        Watch { job: j, t0: now - 16_000.0, end_ms: now - 15_500.0, late_before: 0 }
    }

    #[test]
    fn a_finished_bounce_replaces_the_target_and_leaves_no_temp_file() {
        let (link, reg, _) = Fake::new().start();
        let (target, _old) = target("finish", true);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        let ids = j.ids;
        let w = finished_watch(j, 20);
        let e = watch(w, |_| {});
        let BounceEvent::Done { seconds, lost_seconds, .. } = e else { panic!("not done: {e:?}") };
        let file_s = super::super::wav::info(Path::new(&target)).unwrap().frames() as f64 / 44_100.0;
        assert!((file_s - seconds).abs() < 0.01, "file {file_s:.3} s, bounce {seconds:.3} s (lagging server not trimmed)");
        assert_eq!(lost_seconds, 0.0);
        assert!(leftovers(&target).is_empty(), "left behind: {:?}", leftovers(&target));
        assert_eq!(reg.state(ids), BufState::Free);
    }

    #[test]
    fn watch_reports_audio_lost_to_skipped_callbacks() {
        // CoreAudio skipped callbacks: only 14 s of audio for a 16 s bounce.
        let (link, reg, _) = Fake::new().start();
        let (target, _) = target("lost", false);
        let e = watch(finished_watch(job(&link, &reg, &target, REPLY_TIMEOUT), 14), |_| {});
        let BounceEvent::Done { seconds, lost_seconds, .. } = e else { panic!("not done: {e:?}") };
        assert!((lost_seconds - (seconds - 14.0)).abs() < 0.01, "lost {lost_seconds:.3} s, expected {:.3} s", seconds - 14.0);
    }

    #[test]
    fn a_temp_file_that_cannot_be_measured_still_becomes_the_bounce() {
        let (link, reg, _) = Fake::new().start();
        let (target, _) = target("odd", false);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        std::fs::write(&j.temp, b"not a wav header").unwrap();
        let now = now_ms();
        let e = watch(Watch { job: j, t0: now - 16_000.0, end_ms: now - 15_500.0, late_before: 0 }, |_| {});
        assert!(matches!(e, BounceEvent::Done { lost_seconds, .. } if lost_seconds == 0.0), "got {e:?}");
        assert_eq!(std::fs::read(&target).unwrap(), b"not a wav header");
    }

    #[test]
    fn the_recorder_stops_at_the_chosen_moment_in_one_block() {
        // Timetagged, scsynth stops recording on that exact sample however late it processes the
        // bundle; the buffer is freed in the same bundle (an untimed /b_free could overtake it).
        let (link, reg, log) = Fake::new().start();
        let (target, _) = target("stop", false);
        let before = now_ms();
        let _ = watch(finished_watch(job(&link, &reg, &target, REPLY_TIMEOUT), 20), |_| {});
        let (_, at) = arrived(&log, "/b_close").unwrap();
        let at = at.expect("close not timed");
        assert!(at >= before + STOP_LEAD_MS - 1.0 && at <= now_ms() + STOP_LEAD_MS, "close timed {:.0} ms after the decision", at - before);
        let bundle = log.lock().unwrap().iter().find(|(a, _, _)| a.contains(&"/b_close".to_string())).unwrap().0.clone();
        assert_eq!(bundle, ["/n_free", "/n_free", "/b_close", "/b_free"]);
    }

    #[test]
    fn cancel_while_preparing_keeps_the_users_file_and_leaves_no_temp_file() {
        // A slow scsynth creates the temp file 400 ms after /b_write; Cancel at 100 ms.
        let (link, reg, _) = Fake::new().delay("/b_write", 400).start();
        let (target, old) = target("cancel-open", true);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        let (ids, cancel) = (j.ids, j.cancel.clone());
        cancel_after(&cancel, 100);
        let t = Instant::now();
        let r = start(j, &seq_for(&link), 0.0, 2.0, demo());
        assert!(matches!(r, Err(BounceEvent::Cancelled)), "got {:?}", r.err());
        assert!(t.elapsed() < Duration::from_millis(250), "Cancel took {:?}", t.elapsed());
        std::thread::sleep(Duration::from_millis(600)); // past the late write and the confirmed free
        assert_eq!(std::fs::read(&target).ok(), old, "the user's file was touched");
        assert!(leftovers(&target).is_empty(), "left behind: {:?}", leftovers(&target));
        assert_eq!(reg.state(ids), BufState::Free);
    }

    #[test]
    fn cancel_before_the_write_keeps_the_users_file() {
        let (link, reg, _) = Fake::new().delay("/b_alloc", 300).start();
        let (target, old) = target("cancel-alloc", true);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        cancel_after(&j.cancel, 50);
        let r = start(j, &seq_for(&link), 0.0, 2.0, demo());
        assert!(matches!(r, Err(BounceEvent::Cancelled)));
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(std::fs::read(&target).ok(), old);
        assert!(leftovers(&target).is_empty());
    }

    #[test]
    fn a_failed_open_keeps_the_users_file() {
        let (link, reg, _) = Fake::new().fail("/b_write").start();
        let (target, old) = target("fail-open", true);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        let ids = j.ids;
        let r = start(j, &seq_for(&link), 0.0, 2.0, demo());
        assert!(matches!(&r, Err(BounceEvent::Error { message }) if message.contains("cannot write")), "got {:?}", r.err());
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(std::fs::read(&target).ok(), old);
        assert!(leftovers(&target).is_empty());
        assert_eq!(reg.state(ids), BufState::Free, "the buffer was not freed after the failed write");
    }

    #[test]
    fn a_timeout_ends_the_wait_but_keeps_the_ids_until_scsynth_frees_them() {
        // scsynth (alive: answers /status) never confirms /b_write: Error after the timeout, the
        // buffer stays reserved — no other bounce may use it while commands are queued for it.
        let (link, reg, _) = Fake::new().never("/b_write").start();
        let (target, old) = target("timeout", true);
        let j = job(&link, &reg, &target, Duration::from_millis(200));
        let ids = j.ids;
        let r = start(j, &seq_for(&link), 0.0, 2.0, demo());
        assert!(matches!(&r, Err(BounceEvent::Error { message }) if message.contains("no reply")), "got {:?}", r.err());
        std::thread::sleep(Duration::from_millis(100));
        assert_ne!(reg.state(ids), BufState::Free, "ids released on a timeout");
        assert_eq!(std::fs::read(&target).ok(), old);
    }

    #[test]
    fn a_silent_scsynth_is_reported_dead_and_refuses_new_bounces() {
        let (link, reg, _) = Fake::new().silent().start();
        let (target, _) = target("dead", false);
        let r = start(job(&link, &reg, &target, REPLY_TIMEOUT), &seq_for(&link), 0.0, 2.0, demo());
        assert!(matches!(&r, Err(BounceEvent::Error { message }) if message == DEAD_MESSAGE), "got {:?}", r.err());
        assert_eq!(reg.reserve(temp_path(&target)), Err(DEAD_MESSAGE.into()));
    }

    #[test]
    fn cancel_while_ringing_out_leaves_no_file_and_frees_the_buffer_when_scsynth_confirms() {
        let (link, reg, _) = Fake::new().delay("/b_free", 300).start();
        let (target, old) = target("cancel-close", true);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        let (ids, cancel) = (j.ids, j.cancel.clone());
        cancel_after(&cancel, 50);
        let t = Instant::now();
        // Still ringing out when Cancel comes at 50 ms: the tail must not end the bounce first (a
        // past end time would let the normal close run, and Cancel would only be seen after it).
        let mut w = finished_watch(j, 4);
        w.end_ms = now_ms() + 60_000.0;
        let e = watch(w, |_| {});
        assert_eq!(format!("{e:?}"), "Cancelled");
        assert!(t.elapsed() < Duration::from_millis(200), "Cancel took {:?}", t.elapsed());
        assert_ne!(reg.state(ids), BufState::Free, "freed before scsynth confirmed");
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(reg.state(ids), BufState::Free);
        assert_eq!(std::fs::read(&target).ok(), old);
        assert!(leftovers(&target).is_empty(), "left behind: {:?}", leftovers(&target));
    }

    #[test]
    fn a_failed_start_cleans_up_only_after_the_recorder_would_start() {
        // /b_write is confirmed after 100 ms; the engine is gone at 30 ms, so `play` fails right
        // after the recorder's /s_new (timed at t0). Its cleanup must not run before t0.
        let (link, reg, log) = Fake::new().delay("/b_write", 100).start();
        let (target, _) = target("t0", false);
        let seq = seq_for(&link);
        let s2 = seq.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(30)); s2.lock().unwrap().take(); });
        let r = start(job(&link, &reg, &target, REPLY_TIMEOUT), &seq, 0.0, 2.0, demo());
        assert!(matches!(&r, Err(BounceEvent::Error { message }) if message == "engine not running"), "got {:?}", r.err());
        let t0 = arrived(&log, "/s_new").expect("recorder never started").1.expect("recorder start not timed");
        let cleanup = arrived(&log, "/n_free").expect("no cleanup").1;
        assert!(cleanup.is_some_and(|c| c >= t0), "cleanup timed {cleanup:?}, the recorder starts at {t0}");
        std::thread::sleep(Duration::from_millis(300));
        assert!(leftovers(&target).is_empty(), "left behind: {:?}", leftovers(&target));
    }

    #[test]
    fn cancel_right_after_the_start_stops_the_recorder_after_it_starts() {
        let (link, reg, log) = Fake::new().start();
        let (target, _) = target("early", false);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        cancel_after(&j.cancel, 20);
        let t0 = now_ms() + LEAD_MS;
        let _ = watch(Watch { job: j, t0, end_ms: t0 + 2_000.0, late_before: 0 }, |_| {});
        let at = arrived(&log, "/n_free").expect("no close sent").1;
        assert!(at.is_some_and(|a| a >= t0), "close timed {at:?}, the recorder starts at {t0}");
    }

    #[test]
    fn starting_a_bounce_does_not_hold_the_sequencer_while_the_file_opens() {
        let (link, reg, _) = Fake::new().delay("/b_alloc", 1_000).start();
        let (target, _) = target("lock", false);
        let seq = seq_for(&link);
        let (s2, j) = (seq.clone(), job(&link, &reg, &target, REPLY_TIMEOUT));
        let opening = std::thread::spawn(move || { let _ = start(j, &s2, 0.0, 2.0, demo()); });
        std::thread::sleep(Duration::from_millis(300)); // start() is now waiting for /b_alloc
        let free = seq.try_lock().is_ok();
        let _ = opening;
        assert!(free, "the sequencer was locked while waiting for scsynth — Stop / MIDI / quit would hang");
    }

    #[test]
    fn a_slow_server_opening_or_closing_the_file_is_not_a_failure() {
        // Under CPU load scsynth confirmed /b_alloc after > 3 s and the close after > 5 s.
        let (link, reg, _) = Fake::new().delay("/b_alloc", 4_000).delay("/b_free", 6_000).start();
        let (target, _) = target("slow", false);
        let mut j = job(&link, &reg, &target, REPLY_TIMEOUT);
        j.cancel = Arc::default();
        let w = start(j, &seq_for(&link), 0.0, 0.01, demo()).expect("slow open failed");
        let e = watch(w, |_| {});
        assert!(matches!(e, BounceEvent::Done { .. }), "got {e:?}");
    }

    #[test]
    fn starting_a_bounce_returns_at_once_while_scsynth_is_slow() {
        let (link, reg, _) = Fake::new().never("/b_alloc").start();
        let (target, _) = target("spawn", false);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        cancel_after(&j.cancel, 500);
        let (tx, events) = std::sync::mpsc::channel();
        let t = Instant::now();
        spawn(j, seq_for(&link), 0.0, 2.0, demo(), move |e| { let _ = tx.send(e); },
            Ownership { held: Box::new(|| true), finished: Box::new(|| true) }).unwrap();
        assert!(t.elapsed() < Duration::from_millis(100), "start blocked for {:?}", t.elapsed());
        let e = events.recv_timeout(Duration::from_secs(2)).expect("no event after cancel");
        assert!(matches!(e, BounceEvent::Cancelled), "got {e:?}");
    }

    #[test]
    fn the_slot_is_free_before_the_ui_hears_the_bounce_is_done() {
        let (link, reg, _) = Fake::new().start();
        let (target, _) = target("free-first", false);
        let slot = Arc::new(Slot::default());
        let (tx, events) = std::sync::mpsc::channel();
        let (s2, s3) = (slot.clone(), slot.clone());
        launch(&slot, &reg, &target, |cancel, ids, temp| {
            let (held_c, done_c) = (cancel.clone(), cancel.clone());
            let s5 = slot.clone();
            let j = Job { out: link.sender().unwrap(), rx: link.subscribe(), reg: reg.clone(), ids, target: target.clone(), temp, cancel, late: Arc::default(), timeout: REPLY_TIMEOUT };
            spawn(j, seq_for(&link), 0.0, 0.01, demo(),
                move |e| { if !matches!(e, BounceEvent::Progress { .. }) { let _ = tx.send((e, s3.busy())); } },
                Ownership { held: Box::new(move || s5.holds(&held_c)), finished: Box::new(move || s2.free_if(&done_c)) })
        }).unwrap();
        let (e, busy) = events.recv_timeout(Duration::from_secs(20)).expect("no final event");
        assert!(matches!(e, BounceEvent::Done { .. }), "got {e:?}");
        assert_eq!(busy, None, "the UI heard Done while the slot was still taken");
    }

    /// A bounce abandoned by a restart reports nothing to the UI: the restart already told it, and
    /// a late "cancelled" here would close the overlay of a bounce started after the restart.
    #[test]
    fn an_abandoned_bounce_reports_nothing_to_the_ui() {
        let (link, reg, _) = Fake::new().delay("/b_alloc", 300).start();
        let (target, _) = target("abandoned-quiet", false);
        let slot = Arc::new(Slot::default());
        let (tx, events) = std::sync::mpsc::channel();
        let s2 = slot.clone();
        launch(&slot, &reg, &target, |cancel, ids, temp| {
            let j = Job { out: link.sender().unwrap(), rx: link.subscribe(), reg: reg.clone(), ids, target: target.clone(), temp, cancel: cancel.clone(), late: Arc::default(), timeout: REPLY_TIMEOUT };
            let (held_c, done_c) = (cancel.clone(), cancel.clone());
            let s3 = s2.clone();
            spawn(j, seq_for(&link), 0.0, 2.0, demo(), move |e| { let _ = tx.send(e); },
                Ownership { held: Box::new(move || s3.holds(&held_c)), finished: Box::new(move || s2.free_if(&done_c)) })
        }).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        slot.abandon(); // the restart gives the bounce up while scsynth is still slow
        // Wait until the thread has ended (its sender is dropped), then look at what it said.
        let mut said = Vec::new();
        loop {
            match events.recv_timeout(Duration::from_secs(20)) {
                Ok(e) => said.push(e),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => panic!("the abandoned bounce never ended"),
            }
        }
        assert!(said.is_empty(), "an abandoned bounce reported to the UI: {said:?}");
    }

    /// Start a two-bar bounce on `fake`, give it up after 300 ms (mid-start or mid-recording, as the
    /// fake leaves it), then take the slot for a newer bounce. Returns what the abandoned bounce
    /// reported after that (final events; progress from before the give-up is not counted), how
    /// long its thread took to end, and the slot with the newer bounce's flag.
    fn abandon_after_300_ms(fake: Fake) -> (Vec<BounceEvent>, Duration, Arc<Slot>, Arc<AtomicBool>) {
        let (link, reg, _) = fake.start();
        let (target, _) = target("abandon-mid", false);
        let slot = Arc::new(Slot::default());
        let (tx, events) = std::sync::mpsc::channel();
        let s2 = slot.clone();
        launch(&slot, &reg, &target, |cancel, ids, temp| {
            let (held_c, done_c, s3) = (cancel.clone(), cancel.clone(), s2.clone());
            let j = Job { out: link.sender().unwrap(), rx: link.subscribe(), reg: reg.clone(), ids, target: target.clone(), temp, cancel, late: Arc::default(), timeout: REPLY_TIMEOUT };
            spawn(j, seq_for(&link), 0.0, 2.0, demo(), move |e| { let _ = tx.send(e); },
                Ownership { held: Box::new(move || s3.holds(&held_c)), finished: Box::new(move || s2.free_if(&done_c)) })
        }).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let before: Vec<BounceEvent> = events.try_iter().collect();
        assert!(before.iter().all(|e| matches!(e, BounceEvent::Progress { .. })), "the bounce ended before the restart: {before:?}");
        let gave_up = Instant::now();
        assert!(slot.abandon().is_some(), "there was a bounce to give up");
        let mut newer = None;
        slot.launch(|c| { newer = Some(c); Ok(()) }).unwrap(); // a newer bounce takes the slot
        let newer = newer.unwrap();
        // The abandoned thread must end soon: a bounce still running (2 bars) would take seconds.
        let mut after = Vec::new();
        loop {
            let left = Duration::from_secs(2).saturating_sub(gave_up.elapsed());
            match events.recv_timeout(left) {
                Ok(e) => after.push(e),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => panic!("the abandoned bounce did not end within 2 s"),
            }
        }
        (after, gave_up.elapsed(), slot, newer)
    }

    fn final_events(es: &[BounceEvent]) -> Vec<&BounceEvent> {
        es.iter().filter(|e| !matches!(e, BounceEvent::Progress { .. })).collect()
    }

    /// scsynth never answers the close (it stalls): the abandoned bounce still ends at once, says
    /// nothing, and leaves the newer bounce's slot alone.
    #[test]
    fn an_abandoned_bounce_ends_when_scsynth_never_answers_the_close() {
        let (after, ended, slot, newer) = abandon_after_300_ms(Fake::new().never("/b_close"));
        assert!(final_events(&after).is_empty(), "reported after the give-up: {after:?}");
        assert!(ended < Duration::from_secs(2), "ended after {ended:?}");
        assert!(slot.holds(&newer), "the newer bounce lost its slot");
    }

    /// A dead scsynth (answers nothing, not even /status): the bounce is still waiting to start.
    #[test]
    fn an_abandoned_bounce_ends_when_scsynth_is_dead() {
        let (after, ended, slot, newer) = abandon_after_300_ms(Fake::new().silent());
        assert!(final_events(&after).is_empty(), "reported after the give-up: {after:?}");
        assert!(ended < Duration::from_secs(2), "ended after {ended:?}");
        assert!(slot.holds(&newer), "the newer bounce lost its slot");
    }

    /// scsynth answers the close only after the give-up: the late reply changes nothing for the
    /// newer bounce, and the old thread reports nothing.
    #[test]
    fn an_abandoned_bounce_ignores_a_close_that_is_answered_late() {
        let (after, ended, slot, newer) = abandon_after_300_ms(Fake::new().delay("/b_close", 800));
        assert!(final_events(&after).is_empty(), "reported after the give-up: {after:?}");
        assert!(ended < Duration::from_secs(2), "ended after {ended:?}");
        std::thread::sleep(Duration::from_millis(1000)); // let the late close reply arrive
        assert!(slot.holds(&newer), "a late reply took the newer bounce's slot");
    }

    /// scsynth answers each buffer command twice: the duplicate must not stop the give-up.
    #[test]
    fn an_abandoned_bounce_ends_when_scsynth_answers_twice() {
        let (after, ended, slot, newer) = abandon_after_300_ms(Fake::new().twice("/b_alloc").twice("/b_write"));
        assert!(final_events(&after).is_empty(), "reported after the give-up: {after:?}");
        assert!(ended < Duration::from_secs(2), "ended after {ended:?}");
        assert!(slot.holds(&newer), "the newer bounce lost its slot");
    }

    #[test]
    fn a_launch_that_cannot_start_gives_back_the_slot_and_the_buffer() {
        let reg = Registry::quick();
        let slot = Slot::default();
        let mut got = None;
        let r = launch(&slot, &reg, "/tmp/x.wav", |_, ids, _| { got = Some(ids); Err("no thread".into()) });
        assert_eq!(r, Err("no thread".into()));
        assert_eq!(slot.busy(), None, "slot still taken");
        assert_eq!(reg.state(got.unwrap()), BufState::Free, "buffer still reserved");
    }

    #[test]
    fn one_bounce_at_a_time_until_it_ends() {
        let slot = Slot::default();
        slot.launch(|_| Ok(())).unwrap();
        assert_eq!(slot.launch(|_| Ok(())), Err("a bounce is already running".into()));
        assert_eq!(slot.busy().as_deref(), Some("a bounce is already running"));
        slot.free();
        assert_eq!(slot.busy(), None);
        assert!(slot.launch(|_| Ok(())).is_ok());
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
    fn a_dead_scsynth_is_detected_before_a_bounce_gives_up_waiting() {
        // A wait ends at REPLY_TIMEOUT; dead detection needs DEAD_AFTER of silence within it —
        // otherwise every bounce only ever sees "no reply" and nothing is refused.
        assert!(super::super::buffers::DEAD_AFTER < REPLY_TIMEOUT, "DEAD_AFTER {:?} ≥ REPLY_TIMEOUT {REPLY_TIMEOUT:?}", super::super::buffers::DEAD_AFTER);
    }

    #[test]
    fn a_start_without_a_running_engine_gives_the_buffer_back() {
        // Nothing was sent to scsynth, so nothing will ever confirm a free: unreserve at once.
        let (link, reg, _) = Fake::new().start();
        let (target, _) = target("no-engine", false);
        let j = job(&link, &reg, &target, REPLY_TIMEOUT);
        let ids = j.ids;
        let r = start(j, &Mutex::new(None), 0.0, 2.0, demo());
        assert!(matches!(&r, Err(BounceEvent::Error { message }) if message == "engine not running"), "got {:?}", r.err());
        assert_eq!(reg.state(ids), BufState::Free, "buffer reserved for good");
    }

    #[test]
    fn a_failed_rename_keeps_the_recording_under_a_visible_name() {
        // The target can't be replaced (here: it is a folder; in practice locked by another app).
        let (link, reg, _) = Fake::new().start();
        let (target, _) = target("rename", false);
        std::fs::create_dir_all(&target).unwrap();
        let e = watch(finished_watch(job(&link, &reg, &target, REPLY_TIMEOUT), 2), |_| {});
        let BounceEvent::Error { message } = e else { panic!("expected an error, got {e:?}") };
        let kept = Path::new(&target).with_file_name("take (bounce).wav");
        assert!(message.contains(&kept.display().to_string()), "message doesn't say where the recording is: {message}");
        assert!(super::super::wav::info(&kept).is_ok(), "the finished recording is gone");
        assert!(!leftovers(&target).iter().any(|n| n.contains("pistudio-bounce")), "temp file left: {:?}", leftovers(&target));
    }

    #[test]
    fn temp_files_are_hidden_unique_and_next_to_the_target() {
        let (a, b) = (temp_path("/x/y/take.wav"), temp_path("/x/y/take.wav"));
        assert_ne!(a, b);
        assert_eq!(a.parent(), Some(Path::new("/x/y")));
        assert!(a.file_name().unwrap().to_string_lossy().starts_with(".take.wav.pistudio-bounce-"));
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

#[cfg(test)]
mod slot_tests {
    use super::*;

    /// A bounce that ended after its slot was taken over (abandoned for a restart) must not free the
    /// slot of the bounce that replaced it.
    #[test]
    fn a_finished_bounce_frees_only_its_own_slot() {
        let slot = Slot::default();
        let mut first = None;
        slot.launch(|c| { first = Some(c); Ok(()) }).unwrap();
        let first = first.unwrap();
        slot.abandon();
        let mut second = None;
        slot.launch(|c| { second = Some(c); Ok(()) }).unwrap();
        slot.free_if(&first);
        assert!(slot.busy().is_some(), "the newer bounce still holds the slot");
        let _ = second;
    }

    /// A launch that fails after its bounce was abandoned (and replaced) must not clear the slot of
    /// the bounce that replaced it.
    #[test]
    fn a_failed_launch_after_an_abandon_keeps_the_newer_bounces_slot() {
        let slot = Slot::default();
        let r = slot.launch(|_| {
            slot.abandon();
            slot.launch(|_| Ok(())).expect("the replacement bounce takes the free slot");
            Err("scsynth went away".into())
        });
        assert_eq!(r, Err("scsynth went away".into()));
        assert!(slot.busy().is_some(), "the failed launch freed the replacement bounce's slot");
    }

    /// A thread that panicked while holding the slot's lock must not stop later bounces or a
    /// restart: every use of the slot reads a poisoned lock as it is.
    #[test]
    fn a_poisoned_slot_lock_does_not_stop_bounces() {
        let slot = Arc::new(Slot::default());
        let s = slot.clone();
        let _ = std::thread::spawn(move || {
            let _held = s.0.lock().unwrap();
            panic!("a bounce thread panicked while holding the slot");
        }).join();
        assert!(slot.0.is_poisoned(), "the test did not poison the lock");
        assert_eq!(slot.busy(), None);
        slot.cancel();
        slot.launch(|_| Ok(())).expect("a bounce can start after the poison");
        assert!(slot.busy().is_some());
        slot.abandon();
        assert!(slot.busy().is_none());
    }

    /// The restart tells the UI how the abandoned bounce ended: a bounce the user had already
    /// cancelled stays cancelled; a running one is given up with the restart as the reason.
    #[test]
    fn abandon_says_how_the_bounce_ended() {
        let slot = Slot::default();
        assert!(slot.abandon().is_none(), "nothing to give up");
        slot.launch(|_| Ok(())).unwrap();
        assert!(matches!(slot.abandon(), Some(BounceEvent::Error { message }) if message == "the audio engine was restarted"));
        let slot = Slot::default();
        slot.launch(|_| Ok(())).unwrap();
        slot.cancel();
        assert!(matches!(slot.abandon(), Some(BounceEvent::Cancelled)), "a cancelled bounce was reported as failed by the restart");
    }

    /// Once abandoned, a bounce holds nothing and frees nothing; abandon says whether it gave one up.
    #[test]
    fn an_abandoned_bounce_no_longer_holds_or_frees_the_slot() {
        let slot = Slot::default();
        let mut flag = None;
        slot.launch(|c| { flag = Some(c); Ok(()) }).unwrap();
        let flag = flag.unwrap();
        assert!(slot.holds(&flag));
        assert!(slot.abandon().is_some(), "abandon says it gave a bounce up");
        assert!(!slot.holds(&flag));
        assert!(!slot.free_if(&flag), "the abandoned bounce freed something");
        assert!(slot.abandon().is_none(), "there was nothing left to give up");
    }

    /// Abandoning a bounce cancels it and frees the slot at once, for a restart of a dead engine.
    #[test]
    fn abandoning_cancels_the_bounce_and_frees_the_slot() {
        let slot = Slot::default();
        let mut flag = None;
        slot.launch(|c| { flag = Some(c); Ok(()) }).unwrap();
        let flag = flag.unwrap();
        slot.abandon();
        assert!(flag.load(Ordering::SeqCst), "the bounce is told to stop");
        assert!(slot.busy().is_none(), "the slot is free for the restart");
    }
}

