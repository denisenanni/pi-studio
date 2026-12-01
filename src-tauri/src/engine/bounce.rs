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
/// The recorder stops this long after the tail detector decides, so the timetagged stop reaches
/// scsynth before that moment is rendered.
const STOP_LEAD_MS: f64 = 100.0;
/// How long to wait for scsynth to confirm opening / closing the file. That takes milliseconds,
/// but under CPU load its command thread lagged by seconds (3 s and 5 s timeouts both failed while
/// the file was fine); only a dead server takes 30 s.
const REPLY_TIMEOUT: Duration = Duration::from_secs(30);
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

/// Open the WAV file for writing (blocking until scsynth confirms). Call before starting playback.
fn open_file(out: &OscSender, rx: &Receiver<OscMessage>, path: &str, cancel: &AtomicBool) -> Result<(), String> {
    out.send_bundle(vec![msg("/b_alloc", vec![OscType::Int(BUF), OscType::Int(DISK_FRAMES), OscType::Int(2)])], None)?;
    if let Err(e) = wait_done(rx, "/b_alloc", REPLY_TIMEOUT, cancel) {
        let _ = out.send_bundle(vec![msg("/b_free", vec![OscType::Int(BUF)])], None);
        return Err(e);
    }
    out.send_bundle(
        vec![msg("/b_write", vec![
            OscType::Int(BUF), OscType::String(path.into()), OscType::String("wav".into()),
            OscType::String("int24".into()), OscType::Int(0), OscType::Int(0), OscType::Int(1),
        ])],
        None,
    )?;
    if let Err(e) = wait_done(rx, "/b_write", REPLY_TIMEOUT, cancel) {
        let _ = out.send_bundle(vec![msg("/b_close", vec![OscType::Int(BUF)]), msg("/b_free", vec![OscType::Int(BUF)])], None);
        if e == CANCELLED {
            let _ = std::fs::remove_file(path); // best effort: a slow scsynth may create it later
            return Err(e);
        }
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
    path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot, cancel: Arc<AtomicBool>,
) -> Result<Watch, String> {
    let snapshot = bounce_snapshot(snapshot, to_bar);
    let bar_ms = snapshot.beats_per_bar * 60_000.0 / snapshot.bpm.max(1.0);
    // Lock the sequencer only for stop / play: opening the file waits for scsynth (seconds when it
    // is slow), and Stop, MIDI and quit need the sequencer meanwhile.
    // (each guard is a temporary, released at the end of its statement).
    seq.lock().unwrap().as_ref().ok_or("engine not running")?.stop();
    open_file(&out, &rx, &path, &cancel)?;
    let late_before = late.load(Ordering::SeqCst);
    let t0 = now_ms() + LEAD_MS;
    start_recorder(&out, t0)?;
    seq.lock().unwrap().as_ref().ok_or("engine not running")?.play(from_bar, 0.0, snapshot, Some(t0));
    Ok(Watch {
        out, rx, path, t0,
        end_ms: t0 + (to_bar - from_bar).max(0.0) * bar_ms,
        cancel,
        late,
        late_before,
    })
}

/// Run a whole bounce on its own thread: open the file, play, watch the tail, close. Returns at
/// once — scsynth can take seconds to answer, and the caller (the UI) must not wait for it.
/// Every outcome arrives through `emit`; a cancel while opening ends as `Cancelled`.
#[allow(clippy::too_many_arguments)]
pub fn spawn(
    out: OscSender, rx: Receiver<OscMessage>, seq: Arc<Mutex<Option<Sequencer>>>, late: Arc<AtomicU32>,
    path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot, cancel: Arc<AtomicBool>,
    emit: impl Fn(BounceEvent) + Send + 'static,
) -> Result<(), String> {
    std::thread::Builder::new()
        .name("sonicx-bounce".into())
        .spawn(move || match start(out, rx, &seq, late, path, from_bar, to_bar, snapshot, cancel) {
            Ok(w) => watch(w, emit),
            Err(e) if e == CANCELLED => emit(BounceEvent::Cancelled),
            Err(e) => emit(BounceEvent::Error { message: e }),
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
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
    // Stop on an exact sample a moment from now (cancel: at once). Timetagged, the stop lands
    // there in audio time even when scsynth processes commands late, so the file can't be padded
    // by a lag and a short file means lost audio.
    let stop_at = if cancelled { None } else { Some(now_ms() + STOP_LEAD_MS) };
    let seconds = (stop_at.unwrap_or_else(now_ms) - w.t0) / 1000.0;
    let closed = close_file(&w.out, &w.rx, stop_at, REPLY_TIMEOUT, &w.cancel);
    // Cancelled while recording or while waiting for the close: drop the file either way (scsynth
    // may still be writing to it; the unlinked file disappears when it closes).
    if cancelled || w.cancel.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(PathBuf::from(&w.path));
        emit(BounceEvent::Cancelled);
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
        Err(e) => emit(BounceEvent::Error { message: e }),
    }
}

/// Stop recording and finish the file (header sizes are written on close).
/// Stop the recorder and monitor and close the file — all in one audio block at `at` (unix ms),
/// or as soon as possible with `None`.
fn close_file(out: &OscSender, rx: &Receiver<OscMessage>, at: Option<f64>, timeout: Duration, cancel: &AtomicBool) -> Result<(), String> {
    out.send_bundle(vec![
        msg("/n_free", vec![OscType::Int(REC_NODE)]),
        msg("/n_free", vec![OscType::Int(MON_NODE)]),
        msg("/b_close", vec![OscType::Int(BUF)]),
    ], at)?;
    let r = wait_done(rx, "/b_close", timeout, cancel);
    let _ = out.send_bundle(vec![msg("/b_free", vec![OscType::Int(BUF)])], None);
    r
}

/// `wait_done`'s error when the bounce was cancelled meanwhile.
pub const CANCELLED: &str = "cancelled";

fn wait_done(rx: &Receiver<OscMessage>, cmd: &str, timeout: Duration, cancel: &AtomicBool) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        // Check Cancel at least every 50 ms: a slow scsynth must not keep the user waiting.
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        let left = deadline.checked_duration_since(Instant::now()).ok_or_else(|| format!("{cmd}: no reply"))?;
        let m = match rx.recv_timeout(left.min(Duration::from_millis(50))) {
            Ok(m) => m,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err(format!("{cmd}: no reply")),
        };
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
            start(out, rx, &s2, Arc::default(), "/nonexistent/x.wav".into(), 0.0, 2.0, snap, Arc::default()).map(|_| ())
        });
        std::thread::sleep(Duration::from_millis(300)); // start() is now waiting for /b_alloc
        let free = seq.try_lock().is_ok();
        let result = bouncing.join().unwrap();
        assert!(result.is_err(), "the server failed /b_alloc, so the bounce must fail");
        assert!(free, "the sequencer was locked while waiting for scsynth — Stop / MIDI / quit would hang");
    }

    /// A fake scsynth that answers the first packet it gets (the close bundle) with
    /// `/done /b_close` after `delay_ms`, or never with `None`.
    fn slow_server(delay_ms: Option<u64>) -> super::super::osc::OscLink {
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            let Ok((_, from)) = server.recv_from(&mut buf) else { return };
            let Some(delay) = delay_ms else { return };
            std::thread::sleep(Duration::from_millis(delay));
            let done = msg("/done", vec![OscType::String("/b_close".into()), OscType::Int(BUF)]);
            let _ = server.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
        });
        super::super::osc::OscLink::connect(port, |_| {}).unwrap()
    }

    /// A fake scsynth that answers each listed command with `/done <cmd>` after its delay (ms).
    fn answering(delays: &'static [(&'static str, u64)]) -> super::super::osc::OscLink {
        let server = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut buf = [0u8; 2048];
            while let Ok((n, from)) = server.recv_from(&mut buf) {
                let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
                let msgs = match packet { rosc::OscPacket::Bundle(b) => b.content, m => vec![m] };
                for p in msgs {
                    let rosc::OscPacket::Message(m) = p else { continue };
                    if let Some((cmd, delay)) = delays.iter().find(|(c, _)| *c == m.addr) {
                        let (out, done) = (server.try_clone().unwrap(), msg("/done", vec![OscType::String(cmd.to_string())]));
                        let delay = *delay;
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(delay));
                            let _ = out.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(done)).unwrap(), from);
                        });
                    }
                }
            }
        });
        super::super::osc::OscLink::connect(port, |_| {}).unwrap()
    }

    #[test]
    fn a_slow_server_opening_the_file_is_not_a_failure() {
        // Under CPU load /b_alloc was confirmed after more than 3 s.
        let link = answering(&[("/b_alloc", 4_000), ("/b_write", 0)]);
        let r = open_file(&link.sender().unwrap(), &link.subscribe(), "/tmp/x.wav", &AtomicBool::new(false));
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
        std::thread::spawn(move || { let _ = close_file(&out, &link.subscribe(), Some(stop_at), Duration::from_millis(300), &AtomicBool::new(false)); });
        let mut buf = [0u8; 2048];
        let (n, _) = server.recv_from(&mut buf).unwrap();
        let Ok((_, rosc::OscPacket::Bundle(b))) = rosc::decoder::decode_udp(&buf[..n]) else { panic!("not a bundle") };
        let at_ms = (b.timetag.seconds as f64 - 2_208_988_800.0) * 1000.0 + b.timetag.fractional as f64 / 4_294_967_296.0 * 1000.0;
        assert!((at_ms - stop_at).abs() < 1.0, "bundle timed {:.1} ms from the stop time", at_ms - stop_at);
        let addrs: Vec<String> = b.content.iter().filter_map(|p| match p { rosc::OscPacket::Message(m) => Some(m.addr.clone()), _ => None }).collect();
        assert_eq!(addrs, ["/n_free", "/n_free", "/b_close"]);
    }

    #[test]
    fn cancel_while_closing_ends_at_once_and_leaves_no_file() {
        // scsynth never confirms the close; the user presses Cancel 200 ms in.
        let path = super::super::wav::tests::write_wav("cancel-close.wav", 44_100, false);
        let link = slow_server(None);
        let cancel = Arc::new(AtomicBool::new(false));
        let now = now_ms();
        let w = Watch {
            out: link.sender().unwrap(), rx: link.subscribe(), path: path.display().to_string(),
            t0: now - 16_000.0, end_ms: now - 15_500.0, cancel: cancel.clone(), late: Arc::default(), late_before: 0,
        };
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(200)); c.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        let events = Mutex::new(Vec::new());
        watch(w, |e| events.lock().unwrap().push(e));
        let last = events.into_inner().unwrap().into_iter().find(|e| !matches!(e, BounceEvent::Progress { .. }));
        assert!(t.elapsed() < Duration::from_millis(1_000), "cancel took {:?}", t.elapsed());
        assert!(matches!(last, Some(BounceEvent::Cancelled)), "got {last:?}");
        assert!(!path.exists(), "the cancelled file is still there");
    }

    #[test]
    fn cancel_while_opening_ends_at_once() {
        // scsynth never confirms /b_alloc; the user presses Cancel 200 ms in.
        let link = answering(&[]);
        let seq = Mutex::new(Some(Sequencer::start(link.sender().unwrap(), |_| {})));
        let snap: Snapshot = serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(200)); c.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        let r = start(link.sender().unwrap(), link.subscribe(), &seq, Arc::default(), "/tmp/never.wav".into(), 0.0, 2.0, snap, cancel);
        assert!(t.elapsed() < Duration::from_millis(1_000), "cancel took {:?}", t.elapsed());
        assert_eq!(r.err().as_deref(), Some(CANCELLED));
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
        spawn(link.sender().unwrap(), link.subscribe(), seq, Arc::default(), "/tmp/slow.wav".into(), 0.0, 2.0, snap, cancel,
            move |e| { let _ = tx.send(e); }).unwrap();
        assert!(t.elapsed() < Duration::from_millis(100), "start blocked for {:?}", t.elapsed());
        let e = events.recv_timeout(Duration::from_secs(2)).expect("no event after cancel");
        assert!(matches!(e, BounceEvent::Cancelled), "got {e:?}");
    }

    #[test]
    fn a_slow_server_closing_the_file_is_not_a_failure() {
        // Under CPU load scsynth confirmed /b_close after > 5 s; the file was fine.
        let link = slow_server(Some(6_000));
        let r = close_file(&link.sender().unwrap(), &link.subscribe(), None, REPLY_TIMEOUT, &AtomicBool::new(false));
        assert!(r.is_ok(), "close confirmed after 6 s, but: {r:?}");
    }

    #[test]
    fn a_server_that_never_closes_the_file_is_an_error() {
        let link = slow_server(None);
        let r = close_file(&link.sender().unwrap(), &link.subscribe(), None, Duration::from_millis(300), &AtomicBool::new(false));
        assert!(r.is_err_and(|e| e.contains("no reply")));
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
            out: link.sender().unwrap(), rx: link.subscribe(), path: path.display().to_string(),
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
