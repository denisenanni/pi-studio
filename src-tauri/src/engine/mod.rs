//! Native audio engine: owns the scsynth child process and the OSC link to it.

pub mod bounce;
pub mod buffers;
#[cfg(test)]
mod bounce_rt;
#[cfg(test)]
mod golden;
#[cfg(test)]
mod testaudio;
pub mod osc;
pub mod midi;
pub mod process;
pub mod rand_table;
pub mod sequencer;
pub mod user_samples;
pub mod wav;

use std::process::Child;
use std::sync::atomic::{AtomicU32, Ordering};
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
pub struct UserCache {
    /// Bumped at every boot.
    generation: u64,
    loaded: std::collections::HashMap<String, user_samples::LoadedSample>,
}

#[derive(Default)]
pub struct Engine {
    child: Mutex<Option<Child>>,
    link: Mutex<Option<OscLink>>,
    samples: Mutex<Vec<SampleInfo>>,
    sequencer: Arc<Mutex<Option<Sequencer>>>,
    midi: Mutex<Option<MidiHub>>,
    boot_lock: Mutex<()>,
    /// scsynth `late` warnings seen so far (audio scheduled too late → possible glitch).
    late: Arc<AtomicU32>,
    /// Cancel flag of the bounce in progress, if any.
    bounce: bounce::Slot,
    /// The bounce buffers as this scsynth reports them; a new one with every boot (nothing of an
    /// old server's state carries over).
    buffers: Mutex<Option<Arc<buffers::Registry>>>,
    /// True from the moment a restart is allowed until the new engine has booted (or failed). Bounce
    /// starts are refused meanwhile. Read and written under this lock only, so the check and the flag
    /// cannot be split by a bounce starting in between.
    restarting: Mutex<bool>,
    /// Buffer numbers for user samples: never handed out twice within one scsynth. Reset at every boot.
    user_buffers: Mutex<user_samples::Buffers>,
    /// The user samples loaded into this scsynth. Emptied at every boot, and a load that was in flight
    /// then is not cached (its generation is old).
    user_loaded: Mutex<UserCache>,
    /// One user-sample load at a time; the link itself is not held while waiting.
    user_load: Mutex<()>,
}

impl Engine {
    /// Serialises boots. A boot that panicked poisons the lock; the next boot must still run.
    fn boot_guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.boot_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The restart flag's lock. A panic while it was held must not disable restarts or bounces for
    /// good, so a poisoned lock is used as it is.
    fn restart_lock(&self) -> std::sync::MutexGuard<'_, bool> {
        self.restarting.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reserve the engine for a restart: refuses (with the reason) if a bounce runs or another
    /// restart is under way. Until `end_restart`, bounces cannot start.
    pub fn begin_restart(&self) -> Result<(), String> {
        let mut restarting = self.restart_lock();
        let busy = self.bounce_busy();
        begin_restart(&mut restarting, busy.as_deref())
    }

    /// Give up a bounce still held by a dead engine, so the restart can replace the server under it.
    /// The closing event for the UI, if there was a bounce (the restart sends it once).
    pub fn abandon_bounce(&self) -> Option<bounce::BounceEvent> {
        self.bounce.abandon()
    }

    /// Whether the engine was reserved by `begin_restart`.
    pub fn check_reserved(&self) -> Result<(), String> {
        check_reserved(*self.restart_lock())
    }

    /// Release the reservation (the restart is over, or was given up).
    pub fn end_restart(&self) {
        *self.restart_lock() = false;
    }

    pub fn is_running(&self) -> bool {
        let mut guard = self.child.lock().unwrap();
        match guard.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// Boot scsynth (if needed), wait for `/status.reply`, load Sonic Pi synthdefs.
    pub fn boot(&self, app: &AppHandle) -> Result<BootInfo, String> {
        let _guard = self.boot_guard();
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
        let child = process::spawn_scsynth(&paths, process::SCSYNTH_PORT, move |line| {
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
        // The bounce buffers' only source of truth: every reply from this scsynth, for as long as
        // its link lives (the thread ends when the link is dropped).
        let registry = Arc::new(buffers::Registry::new());
        let (replies, reg) = (link.subscribe(), registry.clone());
        std::thread::Builder::new()
            .name("pistudio-buffers".into())
            .spawn(move || for m in replies { reg.on_reply(&m) })
            .map_err(|e| e.to_string())?;
        *self.buffers.lock().unwrap() = Some(registry);
        *self.link.lock().unwrap() = Some(link);
        // After the link: a load that reads the new generation then also holds the new link.
        self.forget_user_samples();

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
    /// Returns at once (scsynth may take seconds to open the file); everything after — progress,
    /// result, a failed start — arrives as `engine://bounce` events.
    pub fn bounce_start(&self, app: &AppHandle, path: String, from_bar: f64, to_bar: f64, snapshot: Snapshot) -> Result<(), String> {
        // Held until the bounce is launched, so a restart cannot begin in between.
        let restarting = self.restart_lock();
        if let Some(why) = bounce_refusal_while_restarting(*restarting) {
            return Err(why);
        }
        if self.sequencer.lock().unwrap().is_none() {
            return Err("engine not running".into());
        }
        let reg = self.buffers.lock().unwrap().clone().ok_or("engine not running")?;
        let target = path.clone();
        bounce::launch(&self.bounce, &reg, &target, |cancel, ids, temp| {
            let (out, rx) = self.with_link(|l| Ok((l.sender()?, l.subscribe())))?;
            let (finished_cancel, held_cancel) = (cancel.clone(), cancel.clone()); // the bounce frees and reports only while it holds the slot
            let job = bounce::Job { out, rx, reg: reg.clone(), ids, target: path, temp, cancel, late: self.late.clone(), timeout: bounce::REPLY_TIMEOUT };
            let (app, held_app, done_app) = (app.clone(), app.clone(), app.clone());
            let owner = bounce::Ownership {
                held: Box::new(move || held_app.state::<Engine>().bounce.holds(&held_cancel)),
                finished: Box::new(move || done_app.state::<Engine>().bounce.free_if(&finished_cancel)),
            };
            bounce::spawn(job, self.sequencer.clone(), from_bar, to_bar, snapshot,
                move |e| { let _ = app.emit(EVENT_BOUNCE, e); }, owner)
        })
    }

    /// Why a bounce can't start right now (running, or a cancelled one still closing), if so.
    pub fn bounce_busy(&self) -> Option<String> {
        if self.buffers.lock().unwrap().as_ref().is_some_and(|r| r.is_dead()) {
            return Some(buffers::DEAD_MESSAGE.into());
        }
        self.bounce.busy()
    }

    /// Stop a running bounce; the partial file is deleted.
    pub fn bounce_cancel(&self) -> Result<(), String> {
        self.bounce.cancel();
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

    pub fn midi_set_target(&self, targets: Vec<LiveTarget>) {
        if let Some(m) = self.midi.lock().unwrap().as_ref() {
            m.set_target(targets);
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
        // The buffer registry describes this scsynth only; the next boot gets a fresh one.
        self.buffers.lock().unwrap().take();
        if let Some(l) = self.link.lock().unwrap().take() {
            let _ = l.send(osc::msg("/quit", vec![]));
        }
        if let Some(mut c) = self.child.lock().unwrap().take() {
            std::thread::sleep(Duration::from_millis(100));
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// Empties the cache and starts a new generation, and gives the buffer numbers back: the scsynth they
    /// were for is gone. Called at every boot, after the new link is set.
    fn forget_user_samples(&self) {
        let mut cache = self.user_loaded.lock().unwrap_or_else(|e| e.into_inner());
        cache.loaded.clear();
        cache.generation += 1;
        *self.user_buffers.lock().unwrap_or_else(|e| e.into_inner()) = user_samples::Buffers::default();
    }

    /// Caches a loaded sample, unless the engine was restarted since `generation` was read.
    /// Returns false when the cache was emptied since `generation`: the caller then frees the buffer itself.
    fn cache_user_sample(&self, generation: u64, id: &str, loaded: user_samples::LoadedSample) -> bool {
        let mut cache = self.user_loaded.lock().unwrap_or_else(|e| e.into_inner());
        if cache.generation != generation {
            return false;
        }
        cache.loaded.insert(id.to_string(), loaded);
        true
    }

    /// Starts a new generation: a load still in flight when a free begins is not cached, and is freed.
    fn begin_user_free(&self) {
        self.user_loaded.lock().unwrap_or_else(|e| e.into_inner()).generation += 1;
    }

    /// Loads a library sample into a buffer, unless it is loaded already. Waits on the engine (up to
    /// `LOAD_TIMEOUT`), so call it off the main thread. A failed load leaves nothing loaded.
    pub fn load_user_sample(&self, id: &str, path: &str) -> Result<user_samples::LoadedSample, String> {
        let _one_at_a_time = self.user_load.lock().unwrap_or_else(|e| e.into_inner());
        let generation = {
            let cache = self.user_loaded.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(loaded) = cache.loaded.get(id) {
                return Ok(*loaded);
            }
            cache.generation
        };
        // The link is locked only to take a sender and subscribe; the wait happens without it. This comes
        // before the buffer number: a load that cannot start must not use one up.
        let (sender, rx) = self.with_link(|l| Ok((l.sender()?, l.subscribe())))?;
        let bufnum = self.user_buffers.lock().unwrap_or_else(|e| e.into_inner()).allocate()?;
        let io = user_samples::LinkIo { sender, rx };
        let facts = user_samples::load(&io, bufnum, path, user_samples::LOAD_TIMEOUT)?;
        let loaded = user_samples::LoadedSample { bufnum, facts };
        if !self.cache_user_sample(generation, id, loaded) {
            // The song closed while this loaded: nothing will free it later, so it goes now.
            let _ = io.sender.send(osc::msg("/b_free", vec![OscType::Int(bufnum)]));
            return Err("the song closed before the sample loaded".into());
        }
        Ok(loaded)
    }

    /// Frees every user sample in the engine. Does not wait for a load in progress. The caller stops any
    /// playing hits first: a buffer that is still being played must not be freed.
    pub fn free_user_samples(&self) -> Result<(), String> {
        self.begin_user_free();
        // With no engine running, its buffers went with it.
        let Ok(sender) = self.with_link(|l| l.sender()) else {
            self.forget_user_samples();
            return Ok(());
        };
        self.free_loaded(|_| true, |bufnum| sender.send(osc::msg("/b_free", vec![OscType::Int(bufnum)])))
    }

    /// Frees one imported sample's buffer, before its file is deleted. A sample that is not loaded: nothing to free.
    pub fn free_user_sample(&self, id: &str) -> Result<(), String> {
        let Ok(sender) = self.with_link(|l| l.sender()) else {
            self.user_loaded.lock().unwrap_or_else(|e| e.into_inner()).loaded.remove(id);
            return Ok(());
        };
        self.free_loaded(|x| x == id, |bufnum| sender.send(osc::msg("/b_free", vec![OscType::Int(bufnum)])))
    }

    /// Frees each cached sample whose id `wanted` accepts, with `send`. An entry leaves the cache only once its
    /// free was sent, so a failed free leaves it there; the first failure is returned, after the others were tried.
    fn free_loaded(&self, wanted: impl Fn(&str) -> bool, mut send: impl FnMut(i32) -> Result<(), String>) -> Result<(), String> {
        let snapshot: Vec<(String, i32)> = {
            let cache = self.user_loaded.lock().unwrap_or_else(|e| e.into_inner());
            cache.loaded.iter().filter(|(id, _)| wanted(id)).map(|(id, s)| (id.clone(), s.bufnum)).collect()
        };
        let mut first_error = None;
        for (id, bufnum) in snapshot {
            match send(bufnum) {
                Ok(()) => {
                    self.user_loaded.lock().unwrap_or_else(|e| e.into_inner()).loaded.remove(&id);
                    self.user_buffers.lock().unwrap_or_else(|e| e.into_inner()).release(bufnum);
                }
                Err(e) => {
                    first_error.get_or_insert(e);
                }
            }
        }
        first_error.map_or(Ok(()), Err)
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

/// A restart may only stop the engine when it was reserved first (see `engine_restart_begin`).
pub fn check_reserved(restarting: bool) -> Result<(), String> {
    if restarting { Ok(()) } else { Err("the audio engine is not restarting".into()) }
}

/// The restart decision, made by the caller under its lock: `Err` with the reason if it may not
/// stop the engine; otherwise sets `restarting`, which refuses bounce starts until it is cleared.
pub fn begin_restart(restarting: &mut bool, busy: Option<&str>) -> Result<(), String> {
    if *restarting {
        return Err("the audio engine is already restarting".into());
    }
    if let Some(why) = restart_refusal(busy) {
        return Err(why);
    }
    *restarting = true;
    Ok(())
}

/// Why a bounce may not start while the engine is restarting, if so.
pub fn bounce_refusal_while_restarting(restarting: bool) -> Option<String> {
    restarting.then(|| "the audio engine is restarting — try again in a moment".into())
}

/// Why a restart must wait, if so: a bounce is running. A dead engine never blocks a restart,
/// because that is exactly when one is needed.
pub fn restart_refusal(busy: Option<&str>) -> Option<String> {
    match busy {
        None => None,
        Some(buffers::DEAD_MESSAGE) => None,
        // The slot limit clears by itself: there is no bounce the user could cancel.
        Some(why) if why == buffers::ALL_BUSY => Some(why.to_string()),
        Some(why) => Some(format!("{why} — finish or cancel it first")),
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

#[cfg(test)]
mod engine_tests {
    use super::*;

    #[test]
    fn shutdown_drops_the_buffer_registry_with_its_scsynth() {
        let engine = Engine::default();
        *engine.buffers.lock().unwrap() = Some(Arc::new(buffers::Registry::new()));
        engine.shutdown();
        assert!(engine.buffers.lock().unwrap().is_none(), "a registry outlived its scsynth");
    }
}

#[cfg(test)]
mod restart_refusal_tests {
    use super::*;

    #[test]
    fn an_idle_engine_may_restart() {
        assert_eq!(restart_refusal(None), None);
    }

    #[test]
    fn a_dead_engine_may_restart() {
        assert_eq!(restart_refusal(Some(buffers::DEAD_MESSAGE)), None);
    }

    #[test]
    fn a_running_bounce_blocks_the_restart() {
        let why = restart_refusal(Some("Bouncing take.wav")).expect("refused");
        assert!(why.contains("Bouncing take.wav") && why.contains("finish or cancel"), "{why}");
    }
}

#[cfg(test)]
mod restart_guard_tests {
    use super::*;

    #[test]
    fn a_restart_begins_only_when_nothing_bounces_and_then_blocks_bounces() {
        let mut restarting = false;
        assert_eq!(begin_restart(&mut restarting, None), Ok(()));
        assert!(restarting, "the restart must hold the engine from now on");
        assert!(bounce_refusal_while_restarting(restarting).is_some());
    }

    #[test]
    fn a_running_bounce_refuses_the_restart_and_leaves_the_flag_alone() {
        let mut restarting = false;
        let err = begin_restart(&mut restarting, Some("a bounce is already running")).unwrap_err();
        assert!(err.contains("finish or cancel it first"));
        assert!(!restarting);
    }

    #[test]
    fn a_restart_must_be_reserved_before_the_engine_is_stopped() {
        assert!(check_reserved(false).is_err());
        assert!(check_reserved(true).is_ok());
    }

    /// A boot that panics poisons the boot lock; the next boot must still be able to start.
    #[test]
    fn a_poisoned_boot_lock_does_not_block_the_next_boot() {
        let engine = std::sync::Arc::new(Engine::default());
        let held = engine.clone();
        let _ = std::thread::spawn(move || {
            let _guard = held.boot_guard();
            panic!("boot panicked");
        })
        .join();
        assert!(engine.boot_lock.is_poisoned());
        let _again = engine.boot_guard(); // must not panic
    }

    /// When every bounce slot is busy there is no bounce for the user to cancel.
    #[test]
    fn a_slot_limit_refusal_does_not_tell_the_user_to_cancel() {
        let why = restart_refusal(Some(buffers::ALL_BUSY)).unwrap();
        assert!(!why.contains("cancel"), "{why}");
        assert!(why.contains(buffers::ALL_BUSY), "{why}");
    }

    #[test]
    fn a_second_restart_while_one_runs_is_refused_and_keeps_the_flag() {
        let mut restarting = false;
        begin_restart(&mut restarting, None).unwrap();
        let err = begin_restart(&mut restarting, None).unwrap_err();
        assert!(err.contains("already restarting"), "{err}");
        assert!(restarting, "the first restart still holds the engine");
    }

    /// A panic while the lock is held poisons it; that must not disable restarts or bounces for good.
    #[test]
    fn a_poisoned_restart_lock_does_not_disable_restarts() {
        let engine = std::sync::Arc::new(Engine::default());
        let held = engine.clone();
        let _ = std::thread::spawn(move || {
            let _guard = held.restarting.lock().unwrap();
            panic!("boom while holding the restart lock");
        })
        .join();
        assert!(engine.restarting.is_poisoned());
        assert!(engine.begin_restart().is_ok(), "a poisoned lock must not block the restart");
    }

    #[test]
    fn a_dead_engine_may_restart_and_no_bounce_is_refused_when_idle() {
        let mut restarting = false;
        assert_eq!(begin_restart(&mut restarting, Some(buffers::DEAD_MESSAGE)), Ok(()));
        assert!(bounce_refusal_while_restarting(false).is_none());
    }
}


#[cfg(test)]
mod user_sample_cache_tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    fn loaded(bufnum: i32) -> user_samples::LoadedSample {
        user_samples::LoadedSample { bufnum, facts: user_samples::BufferFacts { frames: 1, channels: 1, sample_rate: 44_100.0 } }
    }

    #[test]
    fn a_free_does_not_wait_for_a_load_in_progress() {
        let engine = Arc::new(Engine::default());
        engine.cache_user_sample(0, "a", loaded(1000));
        // A load holds the load lock for its whole wait: the free must not queue behind it.
        let _loading = engine.user_load.lock().unwrap();
        let (tx, rx) = channel();
        let e = engine.clone();
        std::thread::spawn(move || tx.send(e.free_user_samples()).unwrap());
        let r = rx.recv_timeout(Duration::from_secs(2)).expect("free waited for a load in progress");
        assert!(r.is_ok());
    }

    #[test]
    fn a_load_that_outlives_a_restart_is_not_cached_for_the_new_engine() {
        let engine = Engine::default();
        let generation = engine.user_loaded.lock().unwrap().generation;
        engine.forget_user_samples(); // the restart
        engine.cache_user_sample(generation, "a", loaded(1000));
        assert!(engine.user_loaded.lock().unwrap().loaded.is_empty(), "an old load was cached");
        let now = engine.user_loaded.lock().unwrap().generation;
        engine.cache_user_sample(now, "a", loaded(1001));
        assert_eq!(engine.user_loaded.lock().unwrap().loaded.get("a").map(|s| s.bufnum), Some(1001));
    }

    #[test]
    fn a_load_that_finishes_after_a_free_begins_is_not_cached() {
        let engine = Engine::default();
        let generation = engine.user_loaded.lock().unwrap().generation;
        engine.begin_user_free();
        assert!(!engine.cache_user_sample(generation, "a", loaded(1000)), "a load from before the free was cached");
        assert!(engine.user_loaded.lock().unwrap().loaded.is_empty());
        let now = engine.user_loaded.lock().unwrap().generation;
        assert!(engine.cache_user_sample(now, "a", loaded(1001)));
    }

    #[test]
    fn a_restart_gives_the_buffer_numbers_back() {
        let engine = Engine::default();
        let mut used = 0;
        while engine.user_buffers.lock().unwrap().allocate().is_ok() {
            used += 1;
        }
        assert!(used > 0);
        engine.forget_user_samples();
        assert_eq!(engine.user_buffers.lock().unwrap().allocate(), Ok(user_samples::FIRST_BUFNUM));
    }

    #[test]
    fn a_freed_sample_gives_its_buffer_number_back() {
        let engine = Engine::default();
        // Open and close songs with samples more times than there are numbers: each close frees them.
        for round in 0..=(user_samples::END_BUFNUM - user_samples::FIRST_BUFNUM) {
            let bufnum = engine.user_buffers.lock().unwrap().allocate().unwrap_or_else(|e| panic!("round {round}: {e}"));
            let generation = engine.user_loaded.lock().unwrap().generation;
            assert!(engine.cache_user_sample(generation, "a", loaded(bufnum)));
            engine.free_loaded(|_| true, |_| Ok(())).unwrap();
        }
    }

    #[test]
    fn a_load_with_no_engine_running_does_not_use_up_a_buffer_number() {
        let engine = Engine::default();
        for _ in 0..3 {
            let err = engine.load_user_sample("a", "/x/a.wav").unwrap_err();
            assert!(err.contains("not running"), "{err}");
        }
        assert_eq!(engine.user_buffers.lock().unwrap().allocate(), Ok(user_samples::FIRST_BUFNUM));
    }

    #[test]
    fn freeing_one_sample_leaves_the_others_loaded_and_gives_its_number_back() {
        let engine = Engine::default();
        engine.cache_user_sample(0, "a", loaded(1000));
        engine.cache_user_sample(0, "b", loaded(1001));
        let mut sent = Vec::new();
        engine.free_loaded(|id| id == "a", |b| { sent.push(b); Ok(()) }).unwrap();
        assert_eq!(sent, vec![1000]);
        assert!(engine.user_loaded.lock().unwrap().loaded.contains_key("b"), "the other sample was freed too");
        assert!(!engine.user_loaded.lock().unwrap().loaded.contains_key("a"));
        assert_eq!(engine.user_buffers.lock().unwrap().allocate(), Ok(1000), "the freed number was not given back");
    }

    #[test]
    fn a_failed_free_keeps_its_entry_and_the_others_are_still_freed() {
        let engine = Engine::default();
        engine.cache_user_sample(0, "a", loaded(1000));
        engine.cache_user_sample(0, "b", loaded(1001));
        engine.cache_user_sample(0, "c", loaded(1002));
        let mut calls = 0;
        let r = engine.free_loaded(|_| true, |bufnum| {
            calls += 1;
            if bufnum == 1001 { Err("send failed".into()) } else { Ok(()) }
        });
        assert_eq!(r, Err("send failed".to_string()));
        assert_eq!(calls, 3, "a failure stopped the others");
        let left: Vec<i32> = engine.user_loaded.lock().unwrap().loaded.values().map(|s| s.bufnum).collect();
        assert_eq!(left, vec![1001], "only the failed free stays cached");
    }
}
