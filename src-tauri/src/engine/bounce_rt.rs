//! Realtime bounce tests: the bundled scsynth runs for real (audio device, wall clock), the real
//! `Sequencer` plays a fixture song and `bounce::start` + `watch` record it — the same code path as
//! the app's Bounce, minus the UI. They open the audio device and take ~5 s each, so they are
//! `#[ignore]`d: run them with `npm run test:bounce` (outside the sandbox).
//!
//! The `harness_*` tests at the end check the harness itself against a fake scsynth (late, stale,
//! duplicate, failing or missing replies; a failing connect). They are fast and run in `test:all`.

use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rosc::OscType;

use super::bounce::{self, BounceEvent};
use super::osc::{json_to_osc, msg, OscLink};
use super::process::{spawn_scsynth, EnginePaths};
use super::sequencer::{Sequencer, Snapshot};
use super::testaudio::{compare, engine, envelope_with, fixture, read_wav, render, wav_sample_rate, Fixture, START_S};

/// One realtime server at a time: they share the audio device and the CPU.
static SERIAL: Mutex<()> = Mutex::new(());
/// Not the app's port (57130), so a running dev app doesn't get in the way.
const PORT: u16 = 57_160;

struct Server {
    child: Child,
    link: OscLink,
    late: Arc<AtomicU32>,
    seq: Mutex<Option<Sequencer>>,
    reg: Arc<super::buffers::Registry>,
}

impl Server {
    /// Boot scsynth like the app does, load synthdefs and the fixture's samples, send its mixer setup.
    fn boot(f: &Fixture) -> Self {
        let paths = EnginePaths::from_root(&engine()).expect("bundled engine");
        let late = Arc::new(AtomicU32::new(0));
        let counter = late.clone();
        let child = spawn_scsynth(&paths, PORT, move |line| {
            if line.starts_with("late ") {
                counter.fetch_add(1, Ordering::SeqCst);
            }
            eprintln!("[scsynth] {line}");
        })
        .expect("spawn scsynth");
        let mut child = child;
        let link = connect_or_kill(&mut child, || OscLink::connect(PORT, |_| {})).unwrap_or_else(|e| panic!("osc link: {e}"));
        // As in the app: one registry per server, fed by a long-lived listener.
        let reg = Arc::new(super::buffers::Registry::new());
        let (replies, r2) = (link.subscribe(), reg.clone());
        std::thread::spawn(move || for m in replies { r2.on_reply(&m) });
        let s = Self { child, link, late, seq: Mutex::new(None), reg };
        // A second scsynth hangs in CoreAudio start-up while another one (e.g. an open PiStudio) holds
        // the device: say so instead of a bare timeout.
        if let Err(e) = s.link.request(msg("/status", vec![]), |m| m.addr == "/status.reply", Duration::from_millis(500), Duration::from_secs(15)) {
            panic!("{e} — test scsynth not answering; quit PiStudio (and any other scsynth) and retry");
        }
        // Register like the app does: the level monitor's replies only go to notified clients.
        send_once(&s.link, msg("/notify", vec![OscType::Int(1)]), Duration::from_secs(5));
        let dir = paths.synthdefs.display().to_string();
        send_once(&s.link, msg("/d_loadDir", vec![OscType::String(dir)]), Duration::from_secs(30));
        for smp in &f.samples {
            let file = paths.samples.join(format!("{}.flac", smp.name)).display().to_string();
            send_once(&s.link, msg("/b_allocRead", vec![OscType::Int(smp.bufnum), OscType::String(file)]), Duration::from_secs(10));
        }
        let setup = f.setup.iter().cloned().map(|m| json_to_osc(m).expect("setup message")).collect();
        // The setup starts with `/n_free` of the mixer groups (harmless /fail on a fresh server),
        // so wait for /synced by hand instead of `request`, which treats any /fail as an error.
        let rx = s.link.subscribe();
        s.link.send_bundle(setup, None).expect("send setup");
        s.link.send(msg("/sync", vec![OscType::Int(1)])).expect("send /sync");
        wait_synced(&rx, Duration::from_secs(5));
        *s.seq.lock().unwrap() = Some(Sequencer::start(s.link.sender().expect("sender"), |_| {}));
        s
    }
}

/// Connect to the child's server; if that fails, kill (and reap) the child first — until `Server`
/// exists its Drop can't clean up, and an orphan scsynth would hold the audio device.
fn connect_or_kill(child: &mut Child, connect: impl FnOnce() -> Result<OscLink, String>) -> Result<OscLink, String> {
    match connect() {
        Ok(link) => Ok(link),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(e)
        }
    }
}

/// Wait for `/synced` after the setup; `/fail /n_free` is expected on a fresh server.
fn wait_synced(rx: &std::sync::mpsc::Receiver<rosc::OscMessage>, timeout: Duration) {
    // One deadline for the whole wait: level replies keep arriving and must not restart it.
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let left = deadline.checked_duration_since(std::time::Instant::now()).expect("no /synced after the setup");
        let m = rx.recv_timeout(left).expect("no /synced after the setup");
        if m.addr == "/synced" { break; }
        if m.addr == "/fail" && !matches!(m.args.first(), Some(OscType::String(c)) if c == "/n_free") {
            panic!("setup failed: {:?}", m.args);
        }
    }
}

/// Send `m` once (these commands aren't safe to repeat: a second `/notify` fails, a second
/// `/d_loadDir` reloads everything) and wait for the `/done` or `/fail` that names it.
fn send_once(link: &OscLink, m: rosc::OscMessage, timeout: Duration) {
    let rx = link.subscribe();
    let cmd = m.addr.clone();
    // `/b_allocRead`'s reply names the buffer: a late reply for another buffer isn't ours.
    let bufnum = match (cmd.as_str(), m.args.first()) { ("/b_allocRead", Some(OscType::Int(b))) => Some(*b), _ => None };
    link.send(m).expect("send");
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let left = deadline.checked_duration_since(std::time::Instant::now()).unwrap_or_else(|| panic!("{cmd}: no reply"));
        let r = rx.recv_timeout(left).unwrap_or_else(|_| panic!("{cmd}: no reply"));
        let ours = matches!(r.args.first(), Some(OscType::String(c)) if *c == cmd)
            && bufnum.is_none_or(|b| matches!(r.args.get(1), Some(OscType::Int(x)) if *x == b));
        if ours {
            match r.addr.as_str() {
                "/done" => return,
                "/fail" => panic!("{cmd} failed: {:?}", r.args),
                _ => {}
            }
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        drop(self.seq.lock().unwrap().take());
        // Let it quit cleanly: a server killed while it holds the audio device can stall the next one.
        let _ = self.link.send(msg("/quit", vec![]));
        for _ in 0..40 {
            if matches!(self.child.try_wait(), Ok(Some(_))) { return; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `n` threads spinning on the CPU until `stop_at` (unix ms) or until dropped (also when a test panics).
struct Load { stop: Arc<AtomicBool>, until_ms: Arc<std::sync::atomic::AtomicU64>, threads: Vec<std::thread::JoinHandle<()>> }

impl Load {
    fn new(n: usize) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let until_ms = Arc::new(std::sync::atomic::AtomicU64::new(u64::MAX));
        let threads = (0..n).map(|_| {
            let (stop, until_ms) = (stop.clone(), until_ms.clone());
            std::thread::spawn(move || {
                let mut x: u64 = 1;
                while !stop.load(Ordering::Relaxed) && (super::sequencer::now_ms() as u64) < until_ms.load(Ordering::Relaxed) {
                    x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                    std::hint::black_box(x);
                }
            })
        }).collect();
        Self { stop, until_ms, threads }
    }

    fn stop_at(&self, unix_ms: f64) {
        self.until_ms.store(unix_ms as u64, Ordering::Relaxed);
    }
}

impl Drop for Load {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.threads.drain(..).for_each(|t| { let _ = t.join(); });
    }
}

struct Bounced {
    wav: PathBuf,
    rate: u32,
    frames: Vec<[f32; 2]>,
    late: u32,
    lost: f64,
    song_s: f64,
}

/// Bounce the whole fixture song in realtime; `load` keeps every core busy while it plays.
/// Without load, a take that reports lost audio is bounced again once — as a user would after
/// the warning (seen right after the load test, while the audio device recovers).
fn bounce_fixture(name: &str, tag: &str, load: bool) -> Bounced {
    let b = bounce_once(name, tag, load);
    if load || b.lost == 0.0 {
        return b;
    }
    eprintln!("[{tag}] {:.3} s of audio lost (flagged) — bouncing again", b.lost);
    let again = bounce_once(name, &format!("{tag}-again"), load);
    assert_eq!(again.lost, 0.0, "[{tag}] audio lost in two takes in a row ({:.3} s, {:.3} s)", b.lost, again.lost);
    again
}

fn bounce_once(name: &str, tag: &str, load: bool) -> Bounced {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let f = fixture(name);
    let snapshot = f.snapshot.clone();
    let bars = snapshot.length_bars;
    let song_s = bars * snapshot.beats_per_bar * 60.0 / snapshot.bpm;
    let server = Server::boot(&f);

    let dir = std::env::temp_dir().join(format!("pistudio-bounce-rt-{}-{tag}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let wav = dir.join("out.wav");
    let _ = std::fs::remove_file(&wav);

    let load = Load::new(if load { std::thread::available_parallelism().map_or(4, |n| n.get()) } else { 0 });
    let target = wav.display().to_string();
    let temp = bounce::temp_path(&target);
    let job = bounce::Job {
        out: server.link.sender().unwrap(), rx: server.link.subscribe(), reg: server.reg.clone(),
        ids: server.reg.reserve(temp.clone()).expect("a free buffer"), target, temp,
        cancel: Arc::default(), late: server.late.clone(), timeout: bounce::REPLY_TIMEOUT,
    };
    let w = bounce::start(job, &server.seq, 0.0, bars, snapshot).unwrap_or_else(|e| panic!("bounce start: {e:?}"));
    // Load only while the song plays: a glitch there must be flagged. Kept on while the file is
    // finished, it stalls scsynth's audio thread so the close can never be confirmed (diagnosed
    // 2026-12-01) — the test would wait on itself.
    load.stop_at(w.end_ms);
    let done = bounce::watch(w, |_| {});
    drop(load);
    let BounceEvent::Done { late, seconds, peak, lost_seconds: lost, .. } = done else { panic!("bounce did not finish: {done:?}") };
    let rate = wav_sample_rate(&wav);
    let frames = read_wav(&wav);
    let file_s = frames.len() as f64 / rate as f64;
    eprintln!("[{tag}] {seconds:.2} s (file {file_s:.3} s), {rate} Hz, peak {:.1} dB, late {late}, lost {lost:.3} s", 20.0 * peak.max(1e-9).log10());
    // Never longer than the bounce decided, however late scsynth stopped recording (trimmed);
    // shorter only by exactly the audio the bounce reported as lost.
    assert!(file_s <= seconds + 0.03, "[{tag}] file is {file_s:.3} s, longer than the bounce ({seconds:.3} s)");
    assert!((seconds - lost - file_s).abs() <= 0.03,
        "[{tag}] file is {file_s:.3} s for a {seconds:.3} s bounce, but the bounce reported {lost:.3} s lost");
    Bounced { wav, rate, frames, late, lost, song_s }
}

fn db(x: f32) -> f64 { 20.0 * (x.abs().max(1e-9) as f64).log10() }

/// A 16-bit PCM WAV of `frames` frames (a ramp, so the file is not silent) for a user-sample test.
fn write_pcm16(path: &std::path::Path, channels: u16, frames: u32, rate: u32) {
    let mut data = Vec::new();
    for i in 0..frames {
        for _ in 0..channels {
            data.extend_from_slice(&((i % 1000) as i16 * 16).to_le_bytes());
        }
    }
    let mut fmt = Vec::new();
    fmt.extend_from_slice(&1u16.to_le_bytes());
    fmt.extend_from_slice(&channels.to_le_bytes());
    fmt.extend_from_slice(&rate.to_le_bytes());
    fmt.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
    fmt.extend_from_slice(&(channels * 2).to_le_bytes());
    fmt.extend_from_slice(&16u16.to_le_bytes());
    let mut body = b"WAVE".to_vec();
    body.extend_from_slice(b"fmt ");
    body.extend_from_slice(&16u32.to_le_bytes());
    body.extend_from_slice(&fmt);
    body.extend_from_slice(b"data");
    body.extend_from_slice(&(data.len() as u32).to_le_bytes());
    body.extend_from_slice(&data);
    let mut file = b"RIFF".to_vec();
    file.extend_from_slice(&(body.len() as u32).to_le_bytes());
    file.extend_from_slice(&body);
    std::fs::write(path, file).unwrap();
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_user_samples_load_mono_and_stereo_into_scsynth() {
    use super::user_samples::{self, LinkIo, LOAD_TIMEOUT};
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let server = Server::boot(&fixture("golden.song.json"));
    let dir = std::env::temp_dir().join(format!("pistudio-user-rt-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mono = dir.join("mono.wav");
    let stereo = dir.join("stereo.wav");
    write_pcm16(&mono, 1, 4410, 44_100);
    write_pcm16(&stereo, 2, 2205, 22_050);
    let io = LinkIo { sender: server.link.sender().expect("sender"), rx: server.link.subscribe() };
    let m = user_samples::load(&io, 1000, &mono.display().to_string(), LOAD_TIMEOUT).expect("mono load");
    let st = user_samples::load(&io, 1001, &stereo.display().to_string(), LOAD_TIMEOUT).expect("stereo load");
    eprintln!("mono {m:?}, stereo {st:?}");
    assert_eq!((m.frames, m.channels), (4410, 1), "mono facts");
    assert_eq!((st.frames, st.channels), (2205, 2), "stereo facts");
    assert!((st.sample_rate - 22_050.0).abs() < 0.5, "stereo rate {}", st.sample_rate);
    for b in [1000, 1001] {
        io.sender.send(msg("/b_free", vec![OscType::Int(b)])).expect("free");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Writes 16-bit PCM of white noise (LCG, `seed`) and returns the samples the file holds, per channel.
fn write_noise_pcm16(path: &std::path::Path, channels: u16, frames: u32, rate: u32, seed: u64) -> Vec<Vec<f64>> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut per_channel = vec![Vec::with_capacity(frames as usize); channels as usize];
    let mut data = Vec::new();
    for _ in 0..frames {
        for ch in per_channel.iter_mut() {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            let v = ((state >> 48) as i32 - 32_768) as i16;
            data.extend_from_slice(&v.to_le_bytes());
            ch.push(v as f64 / 32_768.0);
        }
    }
    let mut fmt = Vec::new();
    fmt.extend_from_slice(&1u16.to_le_bytes());
    fmt.extend_from_slice(&channels.to_le_bytes());
    fmt.extend_from_slice(&rate.to_le_bytes());
    fmt.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
    fmt.extend_from_slice(&(channels * 2).to_le_bytes());
    fmt.extend_from_slice(&16u16.to_le_bytes());
    let mut body = b"WAVE".to_vec();
    body.extend_from_slice(b"fmt "); body.extend_from_slice(&16u32.to_le_bytes()); body.extend_from_slice(&fmt);
    body.extend_from_slice(b"data"); body.extend_from_slice(&(data.len() as u32).to_le_bytes()); body.extend_from_slice(&data);
    let mut file = b"RIFF".to_vec();
    file.extend_from_slice(&(body.len() as u32).to_le_bytes());
    file.extend_from_slice(&body);
    std::fs::write(path, file).unwrap();
    per_channel
}

/// The normalised correlation of `src` with `out` at the lag (within ±`slack` of `expect`) that matches best:
/// (lag in samples, correlation). 1.0 is the same shape at some gain; noise gives about 0.
fn best_match(src: &[f64], out: &[f64], expect: usize, slack: usize) -> (isize, f64) {
    let mut best = (0isize, f64::MIN);
    for lag in -(slack as isize)..=(slack as isize) {
        let start = expect as isize + lag;
        if start < 0 || start as usize + src.len() > out.len() {
            continue;
        }
        let seg = &out[start as usize..start as usize + src.len()];
        let dot: f64 = src.iter().zip(seg).map(|(a, b)| a * b).sum();
        let (na, nb): (f64, f64) = (src.iter().map(|a| a * a).sum(), seg.iter().map(|b| b * b).sum());
        let corr = dot / (na * nb).sqrt().max(1e-12);
        if corr > best.1 {
            best = (lag, corr);
        }
    }
    best
}

/// The song the user-sample test plays: a mono sample at bar 0 and a stereo one at bar 1, on the mixer
/// groups of the golden fixture. The buffers are the ones the test loaded.
fn user_sample_song(mono: i32, stereo: i32, bpm: f64) -> Snapshot {
    let region = |start: f64, synthdef: &str| serde_json::json!({
        "startBar": start, "lengthBars": 1.0, "patternOffset": 0.0, "patternBars": 1.0, "steps": 16,
        "notes": [], "hits": [{"step": 0, "params": {}, "rrand": {}, "synthdef": synthdef}],
    });
    serde_json::from_value(serde_json::json!({
        "bpm": bpm, "beatsPerBar": 4.0, "lengthBars": 2.0, "cycle": null, "metronome": null,
        "tracks": [
            {"id": "mono", "audible": true, "group": 31101, "bus": 32, "synthdef": "sonic-pi-basic_mono_player",
             "bufnum": mono, "params": {}, "rrand": {}, "regions": [region(0.0, "sonic-pi-basic_mono_player")]},
            {"id": "stereo", "audible": true, "group": 31106, "bus": 48, "synthdef": "sonic-pi-basic_stereo_player",
             "bufnum": stereo, "params": {}, "rrand": {}, "regions": [region(1.0, "sonic-pi-basic_stereo_player")]},
        ],
    })).expect("user-sample song")
}

/// Bounces `snapshot` (bars `0..bars`) on a running server and returns the file (as `Bounced`).
fn bounce_on(server: &Server, snapshot: Snapshot, bars: f64, bpm: f64, tag: &str) -> Bounced {
    let dir = std::env::temp_dir().join(format!("pistudio-user-bounce-{}-{tag}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let wav = dir.join("out.wav");
    let _ = std::fs::remove_file(&wav);
    let target = wav.display().to_string();
    let temp = bounce::temp_path(&target);
    let job = bounce::Job {
        out: server.link.sender().unwrap(), rx: server.link.subscribe(), reg: server.reg.clone(),
        ids: server.reg.reserve(temp.clone()).expect("a free buffer"), target, temp,
        cancel: Arc::default(), late: server.late.clone(), timeout: bounce::REPLY_TIMEOUT,
    };
    let w = bounce::start(job, &server.seq, 0.0, bars, snapshot).unwrap_or_else(|e| panic!("bounce start: {e:?}"));
    let done = bounce::watch(w, |_| {});
    let BounceEvent::Done { lost_seconds, seconds, .. } = done else { panic!("bounce did not finish: {done:?}") };
    let rate = wav_sample_rate(&wav);
    let frames = read_wav(&wav);
    // As bounce_once: the file is the bounce less the audio the bounce reported lost. Lost audio is logged
    // and the content checks below decide whether the samples are there (see the backlog in TODO.md).
    let file_s = frames.len() as f64 / rate as f64;
    eprintln!("[{tag}] lost {lost_seconds:.3} s (bounce {seconds:.3} s, file {file_s:.3} s)");
    assert!((seconds - lost_seconds - file_s).abs() <= 0.03,
        "[{tag}] file is {file_s:.3} s for a {seconds:.3} s bounce, but the bounce reported {lost_seconds:.3} s lost");
    Bounced { wav, rate, frames, late: 0, lost: lost_seconds, song_s: bars * 4.0 * 60.0 / bpm }
}

/// Checks the bounce against the source files: the mono one at 0 s, the stereo one at bar 1 (2 s).
/// The stereo file's left and right hold different noise, so each output channel is compared with
/// each source channel: the left out must match the left source and nothing else, and likewise right.
/// Returns (mono, stereo left, stereo right) correlations at the best lags.
fn assert_bounce_matches(b: &Bounced, mono: &[f64], stereo_l: &[f64], stereo_r: &[f64], bpm: f64, tag: &str) -> (f64, f64, f64, isize) {
    let out_l: Vec<f64> = b.frames.iter().map(|f| f[0] as f64).collect();
    let out_r: Vec<f64> = b.frames.iter().map(|f| f[1] as f64).collect();
    let out_mid: Vec<f64> = out_l.iter().zip(&out_r).map(|(l, r)| (l + r) / 2.0).collect();
    let slack = (0.02 * b.rate as f64) as usize;
    let at_bar_1 = (240.0 / bpm * b.rate as f64).round() as usize; // one 4/4 bar
    let (lag_m, corr_m) = best_match(mono, &out_mid, 0, slack);
    let (lag_ll, corr_ll) = best_match(stereo_l, &out_l, at_bar_1, slack);
    let (lag_rr, corr_rr) = best_match(stereo_r, &out_r, at_bar_1, slack);
    let (lag_lr, corr_lr) = best_match(stereo_r, &out_l, at_bar_1, slack);
    let (lag_rl, corr_rl) = best_match(stereo_l, &out_r, at_bar_1, slack);
    eprintln!("[{tag}] mono->mid {corr_m:.4} lag {lag_m}");
    eprintln!("[{tag}] stereo out L vs src L {corr_ll:.4} lag {lag_ll}; out R vs src R {corr_rr:.4} lag {lag_rr}");
    eprintln!("[{tag}] cross: out L vs src R {corr_lr:.4} lag {lag_lr}; out R vs src L {corr_rl:.4} lag {lag_rl}");
    assert!(corr_m > 0.99, "[{tag}] the mono sample is not in the bounce (correlation {corr_m:.4})");
    assert!(corr_ll > 0.99 && corr_rr > 0.99, "[{tag}] a stereo channel is not in the bounce (L {corr_ll:.4}, R {corr_rr:.4})");
    assert!(corr_lr.abs() < 0.2 && corr_rl.abs() < 0.2, "[{tag}] left and right are mixed (cross {corr_lr:.4}, {corr_rl:.4})");
    assert_eq!(lag_ll, lag_rr, "[{tag}] the stereo channels are delayed against each other");
    (corr_m, corr_ll, corr_rr, lag_ll)
}

/// The user samples on the real server: a missing file is named and does not stop the others; the song
/// bounces with both samples and matches their sources; a restart forgets the buffers and they load and
/// bounce again; freeing the buffers leaves nothing allocated.
#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_user_samples_load_bounce_restart_and_free_on_the_real_server() {
    use super::user_samples::{self, LinkIo, LOAD_TIMEOUT};
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("pistudio-user-rt-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mono_file = dir.join("mono noise.wav");
    let stereo_file = dir.join("stereo noise.wav");
    let missing = dir.join("gone.wav");
    let mono = write_noise_pcm16(&mono_file, 1, 22_050, 44_100, 1);
    let stereo = write_noise_pcm16(&stereo_file, 2, 22_050, 44_100, 2);

    // A fixture with the golden mixer setup and no bundled samples.
    let mut f = fixture("golden.song.json");
    f.samples.clear();

    // First server: a missing file, then the two real ones.
    let mut server = Server::boot(&f);
    let io = LinkIo { sender: server.link.sender().expect("sender"), rx: server.link.subscribe() };
    let err = user_samples::load(&io, 1001, &missing.display().to_string(), LOAD_TIMEOUT).unwrap_err();
    assert!(err.contains("gone.wav"), "the missing file is not named: {err}");
    user_samples::load(&io, 1002, &mono_file.display().to_string(), LOAD_TIMEOUT).expect("mono loads");
    user_samples::load(&io, 1003, &stereo_file.display().to_string(), LOAD_TIMEOUT).expect("stereo loads");
    let first = bounce_on(&server, user_sample_song(1002, 1003, 120.0), 2.0, 120.0, "first");
    assert_bounce_matches(&first, &mono[0], &stereo[0], &stereo[1], 120.0, "first");

    // Restart: the old server is gone with its buffers; the samples load again and play again.
    drop(io);
    drop(server);
    server = Server::boot(&f);
    let io = LinkIo { sender: server.link.sender().expect("sender"), rx: server.link.subscribe() };
    user_samples::load(&io, 1002, &mono_file.display().to_string(), LOAD_TIMEOUT).expect("mono loads after restart");
    user_samples::load(&io, 1003, &stereo_file.display().to_string(), LOAD_TIMEOUT).expect("stereo loads after restart");
    let second = bounce_on(&server, user_sample_song(1002, 1003, 120.0), 2.0, 120.0, "after-restart");

    // Where the stereo sample starts. At 120 BPM bar 1 is 88200 frames, and scsynth starts it on the
    // 64-frame control block at or before that: 88192, so the best lag is -8. At 90 BPM bar 1 is 117600
    // frames, so the predicted lag is -(117600 % 64) = -32. Both are measured, not assumed.
    // (The control block is scsynth's 64-frame block, the bundled build's default.)
    let (_, _, _, lag120) = assert_bounce_matches(&second, &mono[0], &stereo[0], &stereo[1], 120.0, "after-restart, 120 BPM");
    assert_eq!(lag120, -((88_200 % 64) as isize), "120 BPM: the stereo sample did not start on the 64-frame control block before bar 1");
    let slow = bounce_on(&server, user_sample_song(1002, 1003, 90.0), 2.0, 90.0, "90bpm");
    let (_, _, _, lag90) = assert_bounce_matches(&slow, &mono[0], &stereo[0], &stereo[1], 90.0, "90bpm");
    assert_eq!(lag90, -((117_600 % 64) as isize), "90 BPM: the stereo sample did not start on the 64-frame control block before bar 1");

    // Closing the song frees the buffers: the server then reports them as not allocated.
    // scsynth frees a buffer off the audio thread: the free is done when its /done arrives.
    let replies = server.link.subscribe();
    for b in [1002, 1003] {
        io.sender.send(msg("/b_free", vec![OscType::Int(b)])).expect("free");
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            let m = replies.recv_timeout(left).unwrap_or_else(|_| panic!("no /done for the free of buffer {b}"));
            if m.addr == "/done" && m.args.first() == Some(&OscType::String("/b_free".into())) {
                break;
            }
        }
    }
    for b in [1002, 1003] {
        // A freed buffer is reported empty: no frames, no channels.
        let info = server.link.request(msg("/b_query", vec![OscType::Int(b)]), |m| m.addr == "/b_info", Duration::from_millis(200), Duration::from_secs(3))
            .expect("the buffer query");
        assert_eq!(info.args[1..3], [OscType::Int(0), OscType::Int(0)], "buffer {b} still holds audio after the free");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_first_sound_is_at_the_start_of_the_file() {
    let b = bounce_fixture("golden.song.json", "first", false);
    let first = b.frames.iter().position(|[l, r]| db(*l) > -60.0 || db(*r) > -60.0).expect("no sound in the file");
    let ms = first as f64 * 1000.0 / b.rate as f64;
    eprintln!("first sound at {ms:.2} ms");
    assert!(ms <= 5.0, "first sound {ms:.2} ms after the file start ({})", b.wav.display());
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_sounds_like_the_offline_render() {
    let b = bounce_fixture("golden.song.json", "match", false);
    let nrt_path = render(fixture("golden.song.json"), "bounce-rt");
    let nrt_rate = wav_sample_rate(&nrt_path);
    let nrt = read_wav(&nrt_path);
    let nrt = &nrt[(START_S * nrt_rate as f64) as usize..]; // the score starts the song at START_S
    let windows = (b.song_s / 0.02) as usize;
    let rt_env = envelope_with(&b.frames, (b.rate / 50) as usize);
    let nrt_env = envelope_with(nrt, (nrt_rate / 50) as usize);
    assert!(rt_env.len() >= windows, "bounce shorter than the song: {} windows", rt_env.len());
    let problems = compare(&rt_env[..windows], &nrt_env[..windows]);
    // Realtime starts notes on 64-sample control blocks, the offline render doesn't: in quiet decays
    // that can move a 20 ms window by ~2 dB. Allow 1% of windows; a real fault (a missing bar,
    // a dropout) changes dozens.
    eprintln!("{} of {windows} windows outside ±1.5 dB: {problems:?}", problems.len());
    assert!(problems.len() <= windows / 100, "realtime bounce differs from the offline render ({} of {windows} windows):\n{}",
        problems.len(), problems.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_reverb_tail_rings_out() {
    let b = bounce_fixture("bounce-reverb.song.json", "reverb", false);
    let secs = b.frames.len() as f64 / b.rate as f64;
    assert!(b.frames.len() >= b.rate as usize / 2, "bounce shorter than 0.5 s ({} frames) — {}", b.frames.len(), b.wav.display());
    let last = &b.frames[b.frames.len() - b.rate as usize / 2..];
    let peak = last.iter().map(|[l, r]| db(*l).max(db(*r))).fold(-200.0, f64::max);
    eprintln!("file {secs:.2} s (song {:.2} s), last 0.5 s peak {peak:.1} dB", b.song_s);
    assert!(secs > b.song_s + 1.0, "tail too short: {secs:.2} s for a {:.2} s song", b.song_s);
    // Ended by the tail detector, not by the 15 s safety cap (which would always end in silence).
    assert!(secs < b.song_s + 12.0, "tail ran {:.2} s — the detector never saw the sound end", secs - b.song_s);
    assert!(peak < -60.0, "tail cut while still sounding: last 0.5 s peaks at {peak:.1} dB ({})", b.wav.display());
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_no_glitch_warning_without_load() {
    let b = bounce_fixture("golden.song.json", "idle", false);
    assert_eq!(b.late, 0, "glitch warning without any load");
}

#[test]
#[ignore = "realtime: needs the audio device — npm run test:bounce"]
fn bounce_rt_cpu_load_produces_the_glitch_warning() {
    // Busy cores don't always cause a dropout (about half the runs stay clean), so bounce up to 5
    // times (3 left ~1 in 8 suites inconclusive): every damaged file must carry the warning, and
    // at least one run must be damaged —
    // otherwise the test proved nothing and fails as inconclusive.
    let nrt_path = render(fixture("golden.song.json"), "bounce-rt-load");
    let nrt_rate = wav_sample_rate(&nrt_path);
    let nrt = read_wav(&nrt_path);
    let nrt = &nrt[(START_S * nrt_rate as f64) as usize..];
    for run in 1..=5 {
        let b = bounce_fixture("golden.song.json", &format!("load{run}"), true);
        let windows = ((b.song_s / 0.02) as usize).min(b.frames.len() / (b.rate as usize / 50));
        let off = compare(&envelope_with(&b.frames, b.rate as usize / 50)[..windows], &envelope_with(nrt, (nrt_rate / 50) as usize)[..windows]).len();
        eprintln!("load run {run}: late {}, lost {:.3} s, {off} of {windows} windows differ from the offline render", b.late, b.lost);
        if off > windows / 100 {
            // The app warns on late OSC or on lost audio: either one flags the take.
            assert!(b.late > 0 || b.lost > 0.0, "run {run}: file damaged ({off}/{windows} windows off) but no warning — {}", b.wav.display());
            return; // a damaged bounce was flagged: proven
        }
    }
    panic!("inconclusive: every core busy, but no run had a dropout to flag");
}

// ── The harness itself, against a fake scsynth (fast, no audio device: these run in `test:all`) ──

/// A fake scsynth on a free port. Every message it receives is recorded; `reply` returns the
/// (delay ms, message) pairs to answer with, sent from a separate thread so receiving never stalls.
fn fake_server(reply: impl Fn(&rosc::OscMessage) -> Vec<(u64, rosc::OscMessage)> + Send + 'static) -> (u16, Arc<Mutex<Vec<String>>>) {
    let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let port = sock.local_addr().unwrap().port();
    let got = Arc::new(Mutex::new(Vec::new()));
    let seen = got.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok((n, from)) = sock.recv_from(&mut buf) {
            let Ok((_, rosc::OscPacket::Message(m))) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
            seen.lock().unwrap().push(m.addr.clone());
            let (out, replies) = (sock.try_clone().unwrap(), reply(&m));
            std::thread::spawn(move || {
                for (delay, r) in replies {
                    std::thread::sleep(Duration::from_millis(delay));
                    let _ = out.send_to(&rosc::encoder::encode(&rosc::OscPacket::Message(r)).unwrap(), from);
                }
            });
        }
    });
    (port, got)
}

fn done(cmd: &str) -> rosc::OscMessage { msg("/done", vec![OscType::String(cmd.into())]) }

#[test]
fn harness_ignores_a_stale_done_for_another_command() {
    // A late /done of an earlier /d_loadDir arrives first; the sample is only loaded 300 ms later.
    let (port, _) = fake_server(|m| if m.addr == "/b_allocRead" { vec![(0, done("/d_loadDir")), (300, done_for("/b_allocRead", 0))] } else { vec![] });
    let link = OscLink::connect(port, |_| {}).unwrap();
    let t = std::time::Instant::now();
    send_once(&link, msg("/b_allocRead", vec![OscType::Int(0), OscType::String("x.flac".into())]), Duration::from_secs(3));
    assert!(t.elapsed() >= Duration::from_millis(250), "took the stale /done /d_loadDir as the sample's reply after {:?}", t.elapsed());
}

#[test]
fn harness_does_not_resend_while_waiting_for_a_slow_reply() {
    // scsynth answers /notify after 1.2 s (CoreAudio still starting): a resend would get /fail "already registered".
    let (port, got) = fake_server(|m| if m.addr == "/notify" { vec![(1_200, done("/notify"))] } else { vec![] });
    let link = OscLink::connect(port, |_| {}).unwrap();
    send_once(&link, msg("/notify", vec![OscType::Int(1)]), Duration::from_secs(5));
    std::thread::sleep(Duration::from_millis(100));
    let sent = got.lock().unwrap().iter().filter(|a| *a == "/notify").count();
    assert_eq!(sent, 1, "/notify sent {sent} times");
}

#[cfg(unix)]
#[test]
fn harness_leaves_no_process_behind_when_the_connect_fails() {
    // Checked on the child handle, not by PID: a reaped PID can be reused by another process.
    let mut child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    assert!(connect_or_kill(&mut child, || Err("no socket".into())).is_err());
    let exited = child.try_wait().unwrap().is_some();
    if !exited { let _ = child.kill(); let _ = child.wait(); }
    assert!(exited, "child still running after a failed connect — an orphan scsynth would hold the audio device");
}

fn done_for(cmd: &str, arg: i32) -> rosc::OscMessage { msg("/done", vec![OscType::String(cmd.into()), OscType::Int(arg)]) }

#[test]
fn harness_a_duplicate_done_for_another_buffer_is_not_the_reply() {
    // Loading buffer 1: a late duplicate `/done /b_allocRead 0` arrives first, buffer 1 is done 300 ms later.
    let (port, _) = fake_server(|m| match m.args.first() {
        Some(OscType::Int(1)) if m.addr == "/b_allocRead" => vec![(0, done_for("/b_allocRead", 0)), (300, done_for("/b_allocRead", 1))],
        _ => vec![],
    });
    let link = OscLink::connect(port, |_| {}).unwrap();
    let t = std::time::Instant::now();
    send_once(&link, msg("/b_allocRead", vec![OscType::Int(1), OscType::String("y.flac".into())]), Duration::from_secs(3));
    assert!(t.elapsed() >= Duration::from_millis(250), "took buffer 0's /done as buffer 1's after {:?}", t.elapsed());
}

#[test]
fn harness_sync_wait_gives_up_although_other_messages_keep_coming() {
    // Level-monitor replies every 50 ms for 3 s, but /synced never comes: give up after the timeout.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for _ in 0..60 {
            if tx.send(msg("/sonic-pi/amp", vec![])).is_err() { return; }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    let t = std::time::Instant::now();
    let r = std::panic::catch_unwind(|| wait_synced(&rx, Duration::from_millis(300)));
    assert!(r.is_err(), "returned without /synced");
    assert!(t.elapsed() < Duration::from_millis(1_000), "waited {:?} — the timeout restarts on every message", t.elapsed());
}

/// Run `f`, expecting a panic; returns its message and how long it took.
fn panics(f: impl FnOnce() + std::panic::UnwindSafe) -> (String, Duration) {
    let t = std::time::Instant::now();
    let p = std::panic::catch_unwind(f).expect_err("expected a panic");
    let text = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
    (text, t.elapsed())
}

#[test]
fn harness_gives_up_when_the_server_never_answers() {
    let (port, _) = fake_server(|_| vec![]);
    let link = OscLink::connect(port, |_| {}).unwrap();
    let (text, took) = panics(|| send_once(&link, msg("/d_loadDir", vec![OscType::String("x".into())]), Duration::from_millis(300)));
    assert!(text.contains("no reply"), "unexpected panic: {text}");
    assert!(took < Duration::from_millis(1_000), "gave up only after {took:?}");
}

#[test]
fn harness_reports_a_fail_for_its_command() {
    let (port, _) = fake_server(|m| vec![(0, msg("/fail", vec![OscType::String(m.addr.clone()), OscType::String("already registered".into())]))]);
    let link = OscLink::connect(port, |_| {}).unwrap();
    let (text, took) = panics(|| send_once(&link, msg("/notify", vec![OscType::Int(1)]), Duration::from_secs(3)));
    assert!(text.contains("/notify failed"), "unexpected panic: {text}");
    assert!(took < Duration::from_millis(1_000), "the /fail was ignored until the timeout ({took:?})");
}

