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

/// Disk buffer and node ids, outside every range the app otherwise uses.
const BUF: i32 = 4000;
const REC_NODE: i32 = 199_990;
const MON_NODE: i32 = 199_991;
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

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum BounceEvent {
    #[serde(rename_all = "camelCase")]
    Progress { seconds: f64, total_seconds: f64 },
    #[serde(rename_all = "camelCase")]
    Done { path: String, seconds: f64, late: u32, peak: f32 },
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

/// Open the WAV file for writing (blocking until scsynth confirms). Call before starting playback.
fn open_file(out: &OscSender, rx: &Receiver<OscMessage>, path: &str) -> Result<(), String> {
    out.send_bundle(vec![msg("/b_alloc", vec![OscType::Int(BUF), OscType::Int(DISK_FRAMES), OscType::Int(2)])], None)?;
    wait_done(rx, "/b_alloc", Duration::from_secs(3))?;
    out.send_bundle(
        vec![msg("/b_write", vec![
            OscType::Int(BUF), OscType::String(path.into()), OscType::String("wav".into()),
            OscType::String("int24".into()), OscType::Int(0), OscType::Int(0), OscType::Int(1),
        ])],
        None,
    )?;
    if let Err(e) = wait_done(rx, "/b_write", Duration::from_secs(3)) {
        let _ = out.send_bundle(vec![msg("/b_free", vec![OscType::Int(BUF)])], None);
        return Err(format!("cannot write {path}: {e}"));
    }
    Ok(())
}

/// Start the recorder and the level monitor at `t0` (unix ms), tail of the root group.
fn start_recorder(out: &OscSender, t0: f64) -> Result<(), String> {
    out.send_bundle(
        vec![
            msg("/s_new", vec![
                OscType::String("sonic-pi-recorder".into()), OscType::Int(REC_NODE), OscType::Int(1), OscType::Int(0),
                OscType::String("out-buf".into()), OscType::Int(BUF), OscType::String("in_bus".into()), OscType::Int(0),
            ]),
            msg("/s_new", vec![
                OscType::String("sonic-pi-amp_stereo_monitor".into()), OscType::Int(MON_NODE), OscType::Int(1), OscType::Int(0),
                OscType::String("bus".into()), OscType::Int(0),
            ]),
        ],
        Some(t0),
    )
}

/// Start a bounce of bars `from_bar..to_bar`: stop playback, open the file, start the recorder at
/// `t0` (= now + `LEAD_MS`) and play the song once from there. Run `watch` on the result.
#[allow(clippy::too_many_arguments)]
pub fn start(
    out: OscSender, rx: Receiver<OscMessage>, seq: &Mutex<Option<Sequencer>>, late: Arc<AtomicU32>,
    path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot,
) -> Result<Watch, String> {
    let snapshot = bounce_snapshot(snapshot, to_bar);
    let bar_ms = snapshot.beats_per_bar * 60_000.0 / snapshot.bpm.max(1.0);
    // Lock the sequencer only for stop / play: opening the file waits for scsynth (seconds when it
    // is slow), and Stop, MIDI and quit need the sequencer meanwhile.
    // (each guard is a temporary, released at the end of its statement).
    seq.lock().unwrap().as_ref().ok_or("engine not running")?.stop();
    open_file(&out, &rx, &path)?;
    let late_before = late.load(Ordering::SeqCst);
    let t0 = now_ms() + LEAD_MS;
    start_recorder(&out, t0)?;
    seq.lock().unwrap().as_ref().ok_or("engine not running")?.play(from_bar, 0.0, snapshot, Some(t0));
    Ok(Watch {
        out, rx, path, t0,
        end_ms: t0 + (to_bar - from_bar).max(0.0) * bar_ms,
        cancel: Arc::new(AtomicBool::new(false)),
        late,
        late_before,
    })
}

pub struct Watch {
    pub out: OscSender,
    pub rx: Receiver<OscMessage>,
    pub path: String,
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
            && *node == MON_NODE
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
    let seconds = (now_ms() - w.t0) / 1000.0;
    let closed = close_file(&w.out, &w.rx);
    if cancelled {
        let _ = std::fs::remove_file(PathBuf::from(&w.path));
        emit(BounceEvent::Cancelled);
        return;
    }
    match closed {
        Ok(()) => emit(BounceEvent::Done {
            path: w.path,
            seconds,
            late: w.late.load(Ordering::SeqCst).saturating_sub(w.late_before),
            peak,
        }),
        Err(e) => emit(BounceEvent::Error { message: e }),
    }
}

/// Stop recording and finish the file (header sizes are written on close).
fn close_file(out: &OscSender, rx: &Receiver<OscMessage>) -> Result<(), String> {
    out.send_bundle(vec![
        msg("/n_free", vec![OscType::Int(REC_NODE)]),
        msg("/n_free", vec![OscType::Int(MON_NODE)]),
        msg("/b_close", vec![OscType::Int(BUF)]),
    ], None)?;
    let r = wait_done(rx, "/b_close", Duration::from_secs(5));
    let _ = out.send_bundle(vec![msg("/b_free", vec![OscType::Int(BUF)])], None);
    r
}

fn wait_done(rx: &Receiver<OscMessage>, cmd: &str, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        let left = deadline.checked_duration_since(Instant::now()).ok_or_else(|| format!("{cmd}: no reply"))?;
        let m = rx.recv_timeout(left).map_err(|_| format!("{cmd}: no reply"))?;
        let first = match m.args.first() { Some(OscType::String(s)) => s.as_str(), _ => "" };
        if first == cmd {
            if m.addr == "/done" { return Ok(()); }
            if m.addr == "/fail" { return Err(format!("{:?}", m.args)); }
        }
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
        // A "scsynth" that never answers: open_file waits its full timeout for /b_alloc.
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let link = super::super::osc::OscLink::connect(port, |_| {}).unwrap();
        let seq = Arc::new(Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {}))));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let (out, rx, s2) = (link.sender().unwrap(), link.subscribe(), seq.clone());
        let bouncing = std::thread::spawn(move || {
            start(out, rx, &s2, Arc::default(), "/nonexistent/x.wav".into(), 0.0, 2.0, snap).map(|_| ())
        });
        std::thread::sleep(Duration::from_millis(300)); // start() is now waiting for /b_alloc
        let free = seq.try_lock().is_ok();
        let result = bouncing.join().unwrap();
        assert!(result.is_err(), "no server answered, so the bounce must fail");
        assert!(free, "the sequencer was locked while waiting for scsynth — Stop / MIDI / quit would hang");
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
