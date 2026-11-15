//! Audio golden test: render a short fixture song offline with scsynth (`-N`, non-realtime) from
//! exactly the messages the app would send — the frontend's mixer setup (captured by Vitest into
//! `tests/fixtures/golden.song.json`) plus the Rust sequencer's timed notes — and compare the WAV to
//! a committed reference. Catches "it still plays, but it sounds different".
//!
//! Update the reference after an intentional sound change: `npm run test:audio:update`.

use std::path::{Path, PathBuf};
use std::process::Command;

use rosc::{OscBundle, OscMessage, OscPacket, OscTime, OscType};
use serde::Deserialize;

use super::osc::{json_to_osc, msg, JsonMsg};
use super::sequencer::tests::Harness;
use super::sequencer::Snapshot;

const SR: u32 = 44_100;
const T0_MS: f64 = 1_000_000.0;
/// Score time where bar 1 starts (setup happens at 0).
const START_S: f64 = 0.1;
/// Rendered after the last bar so release tails are in the file.
const TAIL_S: f64 = 1.5;
const WINDOW: usize = 882; // 20 ms
const TOLERANCE_DB: f64 = 1.5;

#[derive(Deserialize)]
struct Sample { bufnum: i32, name: String }
#[derive(Deserialize)]
struct Fixture { setup: Vec<JsonMsg>, snapshot: Snapshot, samples: Vec<Sample> }

fn root() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")) }
fn engine() -> PathBuf {
    let e = root().join("resources/engine");
    assert!(e.join("VERSION").exists(), "bundled engine missing at {} — run `npm run fetch-engine`", e.display());
    e
}
fn reference() -> PathBuf { root().join("tests/golden/golden-2bars.wav") }

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("../../tests/fixtures/golden.song.json")).expect("golden fixture")
}

fn osc_time(secs: f64) -> OscTime {
    let s = secs.max(0.0);
    OscTime { seconds: s.floor() as u32, fractional: ((s - s.floor()) * 4_294_967_296.0) as u32 }
}

/// The NRT score: setup at 0, run groups just after, every note at its (relative) timetag, end marker.
fn score(f: Fixture) -> (Vec<u8>, f64) {
    let e = engine();
    let mut timed: Vec<(f64, OscMessage)> = Vec::new();
    timed.push((0.0, msg("/d_loadDir", vec![OscType::String(e.join("synthdefs").display().to_string())])));
    for s in &f.samples {
        let path = e.join("samples").join(format!("{}.flac", s.name));
        timed.push((0.0, msg("/b_allocRead", vec![OscType::Int(s.bufnum), OscType::String(path.display().to_string())])));
    }
    for m in f.setup {
        timed.push((0.0, json_to_osc(m).expect("setup message")));
    }
    let bars = f.snapshot.length_bars;
    let bar_s = f.snapshot.beats_per_bar * 60.0 / f.snapshot.bpm;
    let mut h = Harness::new(42);
    h.play(f.snapshot, 0.0, 0.0, T0_MS);
    h.run_until(T0_MS + (bars * bar_s + 1.0) * 1000.0);
    assert!(!h.playing(), "fixture song should end by itself");
    for (at, m) in h.sent.lock().unwrap().iter() {
        let t = match at { Some(ms) => START_S + (ms - T0_MS) / 1000.0, None => START_S / 2.0 };
        timed.push((t, m.clone()));
    }
    let end = START_S + bars * bar_s + TAIL_S;
    timed.push((end, msg("/c_set", vec![OscType::Int(0), OscType::Int(0)])));
    timed.sort_by(|a, b| a.0.total_cmp(&b.0)); // stable: keeps setup order at t = 0

    let mut out = Vec::new();
    for (t, m) in timed {
        let bytes = rosc::encoder::encode(&OscPacket::Bundle(OscBundle { timetag: osc_time(t), content: vec![OscPacket::Message(m)] })).unwrap();
        out.extend_from_slice(&(bytes.len() as i32).to_be_bytes());
        out.extend_from_slice(&bytes);
    }
    (out, end)
}

/// Render the fixture song to a WAV with the bundled scsynth in non-realtime mode.
fn render(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sonicx-golden-{}-{tag}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (bytes, _) = score(fixture());
    let score_path = dir.join("score.osc");
    std::fs::write(&score_path, bytes).unwrap();
    let wav = dir.join("out.wav");
    let sc = engine().join("supercollider/Resources");
    let out = Command::new(sc.join("scsynth"))
        .args(["-U", &sc.join("plugins").display().to_string(), "-a", "1024", "-b", "4096", "-m", "131072", "-o", "2", "-N"])
        .arg(&score_path).arg("_").arg(&wav).args([&SR.to_string(), "WAV", "int24"])
        .output()
        .expect("run scsynth");
    assert!(out.status.success() && wav.exists(), "scsynth -N failed:\n{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    wav
}

/// Read a 24-bit PCM WAV into stereo frames.
fn read_wav(path: &Path) -> Vec<[f32; 2]> {
    let b = std::fs::read(path).unwrap();
    assert_eq!(&b[0..4], b"RIFF");
    let (mut i, mut channels, mut bits) = (12, 0u16, 0u16);
    while i + 8 <= b.len() {
        let id = &b[i..i + 4];
        let len = u32::from_le_bytes(b[i + 4..i + 8].try_into().unwrap()) as usize;
        let body = &b[i + 8..(i + 8 + len).min(b.len())];
        if id == b"fmt " {
            channels = u16::from_le_bytes([body[2], body[3]]);
            bits = u16::from_le_bytes([body[14], body[15]]);
        } else if id == b"data" {
            assert_eq!((channels, bits), (2, 24), "expected 24-bit stereo");
            return body.as_chunks::<6>().0.iter().map(|f| {
                let s = |o: usize| (((f[o] as i32) << 8 | (f[o + 1] as i32) << 16 | (f[o + 2] as i32) << 24) >> 8) as f32 / 8_388_608.0;
                [s(0), s(3)]
            }).collect();
        }
        i += 8 + len + (len & 1);
    }
    panic!("no data chunk in {}", path.display());
}

/// RMS level per 20 ms window, in dB.
fn envelope(frames: &[[f32; 2]]) -> Vec<f64> {
    frames.chunks(WINDOW).map(|w| {
        let sum: f64 = w.iter().map(|[l, r]| ((*l as f64).powi(2) + (*r as f64).powi(2)) / 2.0).sum();
        let rms = (sum / w.len() as f64).sqrt();
        if rms <= 0.0 { -200.0 } else { 20.0 * rms.log10() }
    }).collect()
}

/// Differences between two envelopes, as readable lines (empty = same within tolerance).
fn compare(out: &[f64], reference: &[f64]) -> Vec<String> {
    let mut problems = Vec::new();
    if out.len().abs_diff(reference.len()) > 1 {
        problems.push(format!("length {} vs reference {} windows (20 ms)", out.len(), reference.len()));
    }
    for (i, (o, r)) in out.iter().zip(reference).enumerate() {
        let at = i as f64 * 0.02;
        if *r > -50.0 && (o - r).abs() > TOLERANCE_DB {
            problems.push(format!("{at:.2} s: {o:.1} dB vs reference {r:.1} dB"));
        } else if *r < -60.0 && *o > -50.0 {
            problems.push(format!("{at:.2} s: {o:.1} dB where the reference is silent"));
        }
    }
    problems
}

#[test]
fn golden_two_bars_sound_like_the_reference() {
    let wav = render("check");
    if std::env::var("SONICX_UPDATE_GOLDEN").is_ok() {
        std::fs::create_dir_all(reference().parent().unwrap()).unwrap();
        std::fs::copy(&wav, reference()).unwrap();
        eprintln!("updated {}", reference().display());
        return;
    }
    assert!(reference().exists(), "no reference yet — run `npm run test:audio:update`");
    let problems = compare(&envelope(&read_wav(&wav)), &envelope(&read_wav(&reference())));
    assert!(problems.is_empty(), "render differs from {} ({} windows):\n{}", reference().display(), problems.len(), problems.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn golden_render_is_deterministic() {
    let (a, b) = (read_wav(&render("a")), read_wav(&render("b")));
    assert_eq!(a.len(), b.len());
    assert!(compare(&envelope(&a), &envelope(&b)).is_empty(), "two renders of the same song differ");
}
