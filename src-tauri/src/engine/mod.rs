//! Native audio engine: owns the scsynth child process and the OSC link to it.

pub mod bounce;
#[cfg(test)]
mod golden;
pub mod osc;
pub mod midi;
pub mod process;
pub mod sequencer;

use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rosc::OscType;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub use osc::JsonMsg;
use osc::OscLink;
pub use process::EnginePaths;
use midi::{LiveTarget, MidiDevice, MidiHub};
use sequencer::{Sequencer, Snapshot};

pub const EVENT_LOG: &str = "engine://log";
pub const EVENT_OSC: &str = "engine://osc";
pub const EVENT_TRANSPORT: &str = "engine://transport";
pub const EVENT_MIDI: &str = "engine://midi";
pub const EVENT_MIDI_DEVICES: &str = "engine://midi-devices";
pub const EVENT_BOUNCE: &str = "engine://bounce";

/// Parsed `/status.reply`.
#[derive(Debug, Clone, Serialize)]
pub struct EngineStatus {
    pub ugens: i32,
    pub synths: i32,
    pub groups: i32,
    pub synthdefs: i32,
    pub avg_cpu: f32,
    pub peak_cpu: f32,
    pub sample_rate: f64,
}

/// A Sonic Pi sample loaded into an scsynth buffer.
#[derive(Debug, Clone, Serialize)]
pub struct SampleInfo {
    pub name: String,
    pub bufnum: i32,
    pub channels: i32,
    pub frames: i32,
    pub sample_rate: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootInfo {
    pub paths: EnginePaths,
    pub status: EngineStatus,
    pub samples: Vec<SampleInfo>,
}

#[derive(Default)]
pub struct Engine {
    child: Mutex<Option<Child>>,
    link: Mutex<Option<OscLink>>,
    samples: Mutex<Vec<SampleInfo>>,
    sequencer: Mutex<Option<Sequencer>>,
    midi: Mutex<Option<MidiHub>>,
    boot_lock: Mutex<()>,
    /// scsynth `late` warnings seen so far (audio scheduled too late → possible glitch).
    late: Arc<AtomicU32>,
    /// Cancel flag of the bounce in progress, if any.
    bounce: Mutex<Option<Arc<AtomicBool>>>,
}

impl Engine {
    pub fn is_running(&self) -> bool {
        let mut guard = self.child.lock().unwrap();
        match guard.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// Boot scsynth (if needed), wait for `/status.reply`, load Sonic Pi synthdefs.
    pub fn boot(&self, app: &AppHandle) -> Result<BootInfo, String> {
        let _guard = self.boot_lock.lock().unwrap();
        let paths = EnginePaths::resolve(app)?;
        if self.is_running() && self.link.lock().unwrap().is_some() {
            let samples = self.samples.lock().unwrap().clone();
            return Ok(BootInfo { status: self.status()?, paths, samples });
        }
        println!("[engine] using {}", paths.scsynth.display());
        self.shutdown();
        // A scsynth left over from a previous run (e.g. the dev app was restarted without a clean
        // exit) would still own our port: ask it to quit before starting a fresh one.
        quit_stale_server(process::SCSYNTH_PORT);

        let log = app.clone();
        let late = self.late.clone();
        let child = process::spawn_scsynth(&paths, move |line| {
            if line.starts_with("late ") {
                late.fetch_add(1, Ordering::SeqCst);
            }
            println!("[scsynth] {line}");
            let _ = log.emit(EVENT_LOG, line);
        })?;
        *self.child.lock().unwrap() = Some(child);

        let ev = app.clone();
        let link = OscLink::connect(process::SCSYNTH_PORT, move |m| {
            // Meters (/sonic-pi/amp) and node lifecycle arrive many times a second — don't log them.
            let noisy = matches!(m.addr.as_str(), "/status.reply" | "/sonic-pi/amp" | "/n_go" | "/n_end");
            if !noisy {
                println!("[osc] {} {:?}", m.addr, m.args);
            }
            let _ = ev.emit(EVENT_OSC, osc::osc_to_json(m));
        })?;
        let tr = app.clone();
        let seq = Sequencer::start(link.sender()?, move |e| {
            let _ = tr.emit(EVENT_TRANSPORT, e);
        });
        *self.sequencer.lock().unwrap() = Some(seq);

        // MIDI keyboards: played straight from the MIDI callback; events also go to the UI.
        let (ev_app, dev_app) = (app.clone(), app.clone());
        match MidiHub::start(
            link.sender()?,
            std::sync::Arc::new(move |e| { let _ = ev_app.emit(EVENT_MIDI, e); }),
            std::sync::Arc::new(move |d: Vec<MidiDevice>| { let _ = dev_app.emit(EVENT_MIDI_DEVICES, d); }),
        ) {
            Ok(hub) => *self.midi.lock().unwrap() = Some(hub),
            Err(e) => self.emit_log(app, format!("[midi] unavailable: {e}")),
        }
        *self.link.lock().unwrap() = Some(link);

        let result = (|| {
            // Poll until the server answers.
            let status = self.status_with(Duration::from_millis(200), Duration::from_secs(15))?;
            self.emit_log(app, format!("[engine] server answering — {:.0} Hz", status.sample_rate));
            // Register for notifications (/n_go, /n_end) and load synthdefs.
            // `/fail /notify` ("too many users") isn't fatal — log it and carry on.
            let notify = self.with_link(|l| {
                l.request(
                    osc::msg("/notify", vec![OscType::Int(1)]),
                    |m| m.addr == "/done" || (m.addr == "/fail" && matches!(m.args.first(), Some(OscType::String(s)) if s == "/notify")),
                    Duration::from_secs(2),
                    Duration::from_secs(5),
                )
            })?;
            if notify.addr == "/fail" {
                self.emit_log(app, format!("[engine] /notify refused: {:?}", notify.args));
            }
            let dir = paths.synthdefs.display().to_string();
            self.with_link(|l| {
                l.request(
                    osc::msg("/d_loadDir", vec![OscType::String(dir.clone())]),
                    |m| m.addr == "/done" && matches!(m.args.first(), Some(OscType::String(s)) if s == "/d_loadDir"),
                    Duration::from_secs(30),
                    Duration::from_secs(30),
                )
            })?;
            let status = self.status()?;
            self.emit_log(app, format!("[engine] synthdefs loaded: {}", status.synthdefs));
            let samples = self.load_samples(&paths)?;
            self.emit_log(app, format!("[engine] samples loaded: {}", samples.len()));
            *self.samples.lock().unwrap() = samples.clone();
            Ok((status, samples))
        })();

        match result {
            Ok((status, samples)) => Ok(BootInfo { paths, status, samples }),
            Err(e) => {
                self.shutdown();
                Err(e)
            }
        }
    }

    /// Load every `.flac` in the samples dir into consecutive buffers and query their shape.
    fn load_samples(&self, paths: &EnginePaths) -> Result<Vec<SampleInfo>, String> {
        let mut files: Vec<_> = std::fs::read_dir(&paths.samples)
            .map_err(|e| format!("cannot read samples dir: {e}"))?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "flac"))
            .collect();
        files.sort();

        self.with_link(|l| {
            let rx = l.subscribe();
            for (i, f) in files.iter().enumerate() {
                l.send(osc::msg("/b_allocRead", vec![OscType::Int(i as i32), OscType::String(f.display().to_string())]))?;
            }
            let deadline = Instant::now() + Duration::from_secs(30);
            let mut done = 0;
            while done < files.len() {
                let left = deadline.checked_duration_since(Instant::now()).ok_or("timeout loading samples")?;
                let m = rx.recv_timeout(left).map_err(|_| "timeout loading samples")?;
                match (m.addr.as_str(), m.args.first()) {
                    ("/done", Some(OscType::String(c))) if c == "/b_allocRead" => done += 1,
                    ("/fail", _) => return Err(format!("sample load failed: {:?}", m.args)),
                    _ => {}
                }
            }

            // /b_query in chunks → /b_info with [bufnum, frames, channels, sr] quads.
            let rx = l.subscribe();
            let all: Vec<i32> = (0..files.len() as i32).collect();
            for chunk in all.chunks(64) {
                l.send(osc::msg("/b_query", chunk.iter().copied().map(OscType::Int).collect()))?;
            }
            let mut info = std::collections::HashMap::new();
            let deadline = Instant::now() + Duration::from_secs(5);
            while info.len() < files.len() {
                let left = deadline.checked_duration_since(Instant::now()).ok_or("timeout querying samples")?;
                let m = rx.recv_timeout(left).map_err(|_| "timeout querying samples")?;
                if m.addr != "/b_info" {
                    continue;
                }
                for q in m.args.chunks(4) {
                    if let [OscType::Int(b), OscType::Int(fr), OscType::Int(ch), OscType::Float(sr)] = q {
                        info.insert(*b, (*fr, *ch, *sr));
                    }
                }
            }

            Ok(files
                .iter()
                .enumerate()
                .map(|(i, f)| {
                    let (frames, channels, sample_rate) = info[&(i as i32)];
                    SampleInfo {
                        name: f.file_stem().unwrap_or_default().to_string_lossy().into_owned(),
                        bufnum: i as i32,
                        channels,
                        frames,
                        sample_rate,
                    }
                })
                .collect())
        })
    }

    pub fn status(&self) -> Result<EngineStatus, String> {
        self.status_with(Duration::from_millis(500), Duration::from_secs(2))
    }

    fn status_with(&self, retry: Duration, timeout: Duration) -> Result<EngineStatus, String> {
        let reply = self.with_link(|l| l.request(osc::msg("/status", vec![]), |m| m.addr == "/status.reply", retry, timeout))?;
        parse_status(&reply.args)
    }

    pub fn send(&self, msgs: Vec<JsonMsg>, at_unix_ms: Option<f64>) -> Result<(), String> {
        let msgs = msgs.into_iter().map(osc::json_to_osc).collect::<Result<Vec<_>, _>>()?;
        self.with_link(|l| {
            if msgs.len() == 1 && at_unix_ms.is_none() {
                l.send(msgs.into_iter().next().unwrap())
            } else {
                l.send_bundle(msgs, at_unix_ms)
            }
        })
    }

    /// Kill scsynth (if running) and drop the OSC link.
    /// Start playback from `from_bar` with the given arrangement snapshot.
    pub fn transport_play(&self, from_bar: f64, count_in: f64, snapshot: Snapshot) -> Result<(), String> {
        self.with_sequencer(|s| s.play(from_bar, count_in, snapshot, None))
    }

    /// Replace what's being played (project edits); applies from the next unscheduled note.
    pub fn transport_update(&self, snapshot: Snapshot) -> Result<(), String> {
        self.with_sequencer(|s| s.update(snapshot))
    }

    pub fn transport_stop(&self) -> Result<(), String> {
        self.with_sequencer(|s| s.stop())
    }

    /// Realtime bounce of bars `from_bar..to_bar` to a WAV at `path` (see `bounce.rs`).
    /// Returns once recording has started; progress/result arrive as `engine://bounce` events.
    pub fn bounce_start(&self, app: &AppHandle, path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot) -> Result<(), String> {
        let mut active = self.bounce.lock().unwrap();
        if active.is_some() {
            return Err("a bounce is already running".into());
        }
        let snapshot = bounce::bounce_snapshot(snapshot, to_bar);
        let bar_ms = snapshot.beats_per_bar * 60_000.0 / snapshot.bpm.max(1.0);

        let (out, rx) = self.with_link(|l| Ok((l.sender()?, l.subscribe())))?;
        self.with_sequencer(|s| s.stop())?;
        bounce::open_file(&out, &rx, &path)?;
        let late_before = self.late.load(Ordering::SeqCst);
        let t0 = sequencer::now_ms() + bounce::LEAD_MS;
        bounce::start_recorder(&out, t0)?;
        self.with_sequencer(|s| s.play(from_bar, 0.0, snapshot, Some(t0)))?;

        let cancel = Arc::new(AtomicBool::new(false));
        *active = Some(cancel.clone());
        let w = bounce::Watch {
            out, rx, path, t0,
            end_ms: t0 + (to_bar - from_bar).max(0.0) * bar_ms,
            cancel,
            late: self.late.clone(),
            late_before,
        };
        let app = app.clone();
        std::thread::Builder::new()
            .name("sonicx-bounce".into())
            .spawn(move || {
                bounce::watch(w, |e| {
                    if !matches!(e, bounce::BounceEvent::Progress { .. }) {
                        app.state::<Engine>().bounce.lock().unwrap().take(); // free for the next bounce
                    }
                    let _ = app.emit(EVENT_BOUNCE, e);
                });
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Stop a running bounce; the partial file is deleted.
    pub fn bounce_cancel(&self) -> Result<(), String> {
        if let Some(flag) = self.bounce.lock().unwrap().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
        self.with_sequencer(|s| s.stop())
    }

    pub fn midi_devices(&self) -> Vec<MidiDevice> {
        self.midi.lock().unwrap().as_ref().map(|m| m.devices()).unwrap_or_default()
    }

    pub fn midi_select(&self, id: Option<String>) {
        if let Some(m) = self.midi.lock().unwrap().as_ref() {
            m.select(id);
        }
    }

    pub fn midi_inject(&self, bytes: &[u8], device: &str) {
        if let Some(m) = self.midi.lock().unwrap().as_ref() {
            m.inject(bytes, device);
        }
    }

    pub fn midi_set_target(&self, target: Option<LiveTarget>) {
        if let Some(m) = self.midi.lock().unwrap().as_ref() {
            m.set_target(target);
        }
    }

    fn with_sequencer(&self, f: impl FnOnce(&Sequencer)) -> Result<(), String> {
        let guard = self.sequencer.lock().unwrap();
        f(guard.as_ref().ok_or("engine not running")?);
        Ok(())
    }

    pub fn shutdown(&self) {
        // Stop the sequencer thread first so nothing is sent to a dying server.
        drop(self.midi.lock().unwrap().take());
        drop(self.sequencer.lock().unwrap().take());
        self.samples.lock().unwrap().clear();
        if let Some(l) = self.link.lock().unwrap().take() {
            let _ = l.send(osc::msg("/quit", vec![]));
        }
        if let Some(mut c) = self.child.lock().unwrap().take() {
            std::thread::sleep(Duration::from_millis(100));
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    fn with_link<T>(&self, f: impl FnOnce(&OscLink) -> Result<T, String>) -> Result<T, String> {
        let guard = self.link.lock().unwrap();
        let link = guard.as_ref().ok_or("engine not running")?;
        f(link)
    }

    fn emit_log(&self, app: &AppHandle, line: String) {
        println!("{line}");
        let _ = app.emit(EVENT_LOG, line);
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn parse_status(args: &[OscType]) -> Result<EngineStatus, String> {
    let int = |i: usize| match args.get(i) { Some(OscType::Int(v)) => *v, _ => 0 };
    let float = |i: usize| match args.get(i) {
        Some(OscType::Float(v)) => *v as f64,
        Some(OscType::Double(v)) => *v,
        _ => 0.0,
    };
    // /status.reply: 1, ugens, synths, groups, synthdefs, avgCPU, peakCPU, nominalSR, actualSR
    Ok(EngineStatus {
        ugens: int(1),
        synths: int(2),
        groups: int(3),
        synthdefs: int(4),
        avg_cpu: float(5) as f32,
        peak_cpu: float(6) as f32,
        sample_rate: float(8),
    })
}

/// Send `/quit` to whatever scsynth listens on `port` and give it a moment to exit.
fn quit_stale_server(port: u16) {
    let Ok(sock) = std::net::UdpSocket::bind("127.0.0.1:0") else { return };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(150)));
    let status = rosc::encoder::encode(&rosc::OscPacket::Message(osc::msg("/status", vec![]))).unwrap_or_default();
    if sock.send_to(&status, ("127.0.0.1", port)).is_err() {
        return;
    }
    let mut buf = [0u8; 512];
    if sock.recv_from(&mut buf).is_err() {
        return; // nothing answering — the port is free
    }
    println!("[engine] found a leftover scsynth on port {port}; asking it to quit");
    let quit = rosc::encoder::encode(&rosc::OscPacket::Message(osc::msg("/quit", vec![]))).unwrap_or_default();
    let _ = sock.send_to(&quit, ("127.0.0.1", port));
    std::thread::sleep(Duration::from_millis(400));
}
