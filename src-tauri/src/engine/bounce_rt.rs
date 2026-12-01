//! Realtime bounce tests: the bundled scsynth runs for real (audio device, wall clock), the real
//! `Sequencer` plays a fixture song and `bounce::start` + `watch` record it — the same code path as
//! the app's Bounce, minus the UI. They open the audio device and take ~5 s each, so they are
//! `#[ignore]`d: run them with `npm run test:bounce` (outside the sandbox).

use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rosc::OscType;

use super::bounce::{self, BounceEvent};
use super::osc::{json_to_osc, msg, OscLink};
use super::process::{spawn_scsynth, EnginePaths};
use super::sequencer::Sequencer;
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
        // Until `Server` exists its Drop can't clean up: don't leave an orphan holding the audio device.
        let mut child = child;
        let link = OscLink::connect(PORT, |_| {}).unwrap_or_else(|e| {
            let _ = child.kill();
            let _ = child.wait();
            panic!("osc link: {e}");
        });
        let s = Self { child, link, late, seq: Mutex::new(None) };
        // A second scsynth hangs in CoreAudio start-up while another one (e.g. an open SonicX) holds
        // the device: say so instead of a bare timeout.
        if let Err(e) = s.link.request(msg("/status", vec![]), |m| m.addr == "/status.reply", Duration::from_millis(500), Duration::from_secs(15)) {
            panic!("{e} — test scsynth not answering; quit SonicX (and any other scsynth) and retry");
        }
        // Register like the app does: the level monitor's replies only go to notified clients.
        s.send_once(msg("/notify", vec![OscType::Int(1)]), Duration::from_secs(5));
        let dir = paths.synthdefs.display().to_string();
        s.send_once(msg("/d_loadDir", vec![OscType::String(dir)]), Duration::from_secs(30));
        for smp in &f.samples {
            let file = paths.samples.join(format!("{}.flac", smp.name)).display().to_string();
            s.send_once(msg("/b_allocRead", vec![OscType::Int(smp.bufnum), OscType::String(file)]), Duration::from_secs(10));
        }
        let setup = f.setup.iter().cloned().map(|m| json_to_osc(m).expect("setup message")).collect();
        // The setup starts with `/n_free` of the mixer groups (harmless /fail on a fresh server),
        // so wait for /synced by hand instead of `request`, which treats any /fail as an error.
        let rx = s.link.subscribe();
        s.link.send_bundle(setup, None).expect("send setup");
        s.link.send(msg("/sync", vec![OscType::Int(1)])).expect("send /sync");
        loop {
            let m = rx.recv_timeout(Duration::from_secs(5)).expect("no /synced after the setup");
            if m.addr == "/synced" { break; }
            if m.addr == "/fail" && !matches!(m.args.first(), Some(OscType::String(c)) if c == "/n_free") {
                panic!("setup failed: {:?}", m.args);
            }
        }
        *s.seq.lock().unwrap() = Some(Sequencer::start(s.link.sender().expect("sender"), |_| {}));
        s
    }

    /// Send `m` once (these commands aren't safe to repeat: a second `/notify` fails, a second
    /// `/d_loadDir` reloads everything) and wait for the `/done` or `/fail` that names it.
    fn send_once(&self, m: rosc::OscMessage, timeout: Duration) {
        let rx = self.link.subscribe();
        let cmd = m.addr.clone();
        self.link.send(m).expect("send");
        let deadline = std::time::Instant::now() + timeout;
        loop {
            let left = deadline.checked_duration_since(std::time::Instant::now()).unwrap_or_else(|| panic!("{cmd}: no reply"));
            let r = rx.recv_timeout(left).unwrap_or_else(|_| panic!("{cmd}: no reply"));
            if matches!(r.args.first(), Some(OscType::String(c)) if *c == cmd) {
                match r.addr.as_str() {
                    "/done" => return,
                    "/fail" => panic!("{cmd} failed: {:?}", r.args),
                    _ => {}
                }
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

/// `n` threads spinning on the CPU until dropped (also when a test panics).
struct Load { stop: Arc<AtomicBool>, threads: Vec<std::thread::JoinHandle<()>> }

impl Load {
    fn new(n: usize) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let threads = (0..n).map(|_| {
            let stop = stop.clone();
            std::thread::spawn(move || {
                let mut x: u64 = 1;
                while !stop.load(Ordering::Relaxed) {
                    x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                    std::hint::black_box(x);
                }
            })
        }).collect();
        Self { stop, threads }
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
    song_s: f64,
}

/// Bounce the whole fixture song in realtime; `load` keeps every core busy meanwhile.
fn bounce_fixture(name: &str, tag: &str, load: bool) -> Bounced {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let f = fixture(name);
    let snapshot = f.snapshot.clone();
    let bars = snapshot.length_bars;
    let song_s = bars * snapshot.beats_per_bar * 60.0 / snapshot.bpm;
    let server = Server::boot(&f);

    let dir = std::env::temp_dir().join(format!("sonicx-bounce-rt-{}-{tag}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let wav = dir.join("out.wav");
    let _ = std::fs::remove_file(&wav);

    let load = Load::new(if load { std::thread::available_parallelism().map_or(4, |n| n.get()) } else { 0 });
    let w = bounce::start(
        server.link.sender().unwrap(), server.link.subscribe(), &server.seq, server.late.clone(),
        wav.display().to_string(), 0.0, bars, snapshot,
    )
    .expect("bounce start");
    let events = Mutex::new(Vec::new());
    bounce::watch(w, |e| events.lock().unwrap().push(e));
    drop(load);

    let done = events.into_inner().unwrap().into_iter().find(|e| !matches!(e, BounceEvent::Progress { .. }));
    let Some(BounceEvent::Done { late, seconds, peak, .. }) = done else { panic!("bounce did not finish: {done:?}") };
    let rate = wav_sample_rate(&wav);
    let frames = read_wav(&wav);
    eprintln!("[{tag}] {seconds:.2} s, {rate} Hz, peak {:.1} dB, late {late}", 20.0 * peak.max(1e-9).log10());
    Bounced { wav, rate, frames, late, song_s }
}

fn db(x: f32) -> f64 { 20.0 * (x.abs().max(1e-9) as f64).log10() }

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
    let b = bounce_fixture("golden.song.json", "load", true);
    let nrt_path = render(fixture("golden.song.json"), "bounce-rt-load");
    let nrt_rate = wav_sample_rate(&nrt_path);
    let nrt = read_wav(&nrt_path);
    let nrt = &nrt[(START_S * nrt_rate as f64) as usize..];
    let windows = ((b.song_s / 0.02) as usize).min(b.frames.len() / (b.rate as usize / 50));
    let off = compare(&envelope_with(&b.frames, b.rate as usize / 50)[..windows], &envelope_with(nrt, (nrt_rate / 50) as usize)[..windows]);
    eprintln!("under load: late {}, {} of {windows} windows differ from the offline render", b.late, off.len());
    assert!(b.late > 0, "every core busy, but no glitch warning (late = 0) — {}", b.wav.display());
}
