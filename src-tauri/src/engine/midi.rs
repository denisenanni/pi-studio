//! MIDI keyboard input (midir → CoreMIDI on macOS, ALSA on Linux).
//!
//! A hub thread keeps connections to the MIDI inputs (all by default, or one picked) and re-scans
//! every couple of seconds so keyboards can be plugged in/out while PiStudio runs. Incoming messages
//! are played *directly* on scsynth from the MIDI callback (no round trip through the UI), and
//! also forwarded to the frontend (indicator + recording).
//!
//! Sonic Pi synths have fixed-length envelopes (no gate), so a held key starts the note with a
//! very long sustain; releasing the key fades `amp` to 0 over the track's release time and frees
//! the node afterwards.

use std::collections::HashMap;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use midir::{MidiInput, MidiInputConnection};
use rosc::{OscMessage, OscType};
use serde::{Deserialize, Serialize};

use super::osc::{msg, OscSender};

const RESCAN: Duration = Duration::from_secs(2);
const CLIENT_NAME: &str = "PiStudio";
/// Live notes use a node-id range nobody else touches.
const LIVE_NODE_BASE: i32 = 1_950_000_000;
const LIVE_NODE_MAX: i32 = 2_140_000_000;
/// "Held" notes: sustain long enough for any key press (seconds).
const HOLD_SECONDS: f32 = 3600.0;
const BEND_RANGE: f64 = 2.0; // semitones each way

// ── Frontend-facing types ───────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MidiDevice {
    pub id: String,
    pub name: String,
    pub connected: bool,
}

/// One incoming message, as sent to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiEvent {
    /// "on" | "off" | "cc" | "bend"
    pub kind: &'static str,
    pub note: u8,
    pub velocity: u8,
    pub controller: u8,
    pub value: i32,
    pub unix_ms: f64,
    pub device: String,
}

/// What live MIDI plays: a track's instrument, resolved by the frontend.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTarget {
    pub group: i32,
    pub bus: i32,
    pub synthdef: String,
    /// Sample tracks: the buffer (keys pitch it; middle C = original pitch).
    pub bufnum: Option<i32>,
    #[serde(default)]
    pub params: HashMap<String, f64>,
    pub bpm: f64,
}

// ── Live player (runs inside the MIDI callback) ─────────────────────────────

struct Held {
    node: i32,
    note: u8,
}

struct Player {
    out: OscSender,
    target: Option<LiveTarget>,
    held: Vec<Held>,       // sounding synth notes (key down, or kept by the pedal)
    pedal_kept: Vec<u8>,   // keys released while the sustain pedal is down
    keys_down: Vec<u8>,
    pedal: bool,
    bend: f64,             // semitones
    cutoff: Option<f64>,   // from the mod wheel once it has moved
    next_node: i32,
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

fn is_beat_param(k: &str) -> bool {
    matches!(k, "attack" | "decay" | "sustain" | "release") || k.ends_with("_slide")
}

impl Player {
    fn alloc(&mut self) -> i32 {
        let id = self.next_node;
        self.next_node = if id >= LIVE_NODE_MAX { LIVE_NODE_BASE } else { id + 1 };
        id
    }

    fn send(&self, msgs: Vec<OscMessage>, at: Option<f64>) {
        let _ = self.out.send_bundle(msgs, at);
    }

    fn release_secs(&self) -> f64 {
        let Some(t) = &self.target else { return 0.1 };
        let beats = t.params.get("release").copied().unwrap_or(0.3);
        (beats * 60.0 / t.bpm.max(1.0)).max(0.02)
    }

    fn note_on(&mut self, note: u8, velocity: u8) {
        let Some(t) = self.target.clone() else { return };
        let vel = velocity as f64 / 127.0;
        let beat_sec = 60.0 / t.bpm.max(1.0);
        let id = self.alloc();
        let mut args = vec![
            OscType::String(t.synthdef.clone()),
            OscType::Int(id),
            OscType::Int(0),
            OscType::Int(t.group),
            OscType::String("out_bus".into()),
            OscType::Int(t.bus),
        ];
        let push = |args: &mut Vec<OscType>, k: &str, v: f64| {
            args.push(OscType::String(k.into()));
            args.push(OscType::Float(v as f32));
        };

        if let Some(buf) = t.bufnum {
            // Sample track: one-shot, pitched by key around middle C.
            let rate = 2f64.powf((note as f64 - 60.0) / 12.0) * t.params.get("rate").copied().unwrap_or(1.0);
            args.push(OscType::String("buf".into()));
            args.push(OscType::Int(buf));
            push(&mut args, "amp", t.params.get("amp").copied().unwrap_or(1.0) * vel);
            push(&mut args, "rate", rate);
            for (k, v) in &t.params {
                if !matches!(k.as_str(), "amp" | "rate" | "buf" | "out_bus") {
                    push(&mut args, k, if is_beat_param(k) { v * beat_sec } else { *v });
                }
            }
            self.send(vec![msg("/s_new", args)], None);
            return;
        }

        for (k, v) in &t.params {
            if !matches!(k.as_str(), "amp" | "note" | "out_bus" | "sustain" | "release") && !(k == "cutoff" && self.cutoff.is_some()) {
                push(&mut args, k, if is_beat_param(k) { v * beat_sec } else { *v });
            }
        }
        push(&mut args, "note", note as f64 + self.bend);
        push(&mut args, "note_slide", 0.02);
        push(&mut args, "amp", t.params.get("amp").copied().unwrap_or(1.0) * vel);
        push(&mut args, "sustain", HOLD_SECONDS as f64);
        push(&mut args, "release", self.release_secs());
        if let Some(c) = self.cutoff {
            push(&mut args, "cutoff", c);
        }
        self.send(vec![msg("/s_new", args)], None);
        self.held.push(Held { node: id, note });
    }

    fn release_note(&mut self, note: u8) {
        let rel = self.release_secs();
        let (gone, keep): (Vec<Held>, Vec<Held>) = self.held.drain(..).partition(|h| h.note == note);
        self.held = keep;
        if gone.is_empty() {
            return;
        }
        let mut fade = Vec::new();
        let mut free = Vec::new();
        for h in gone {
            fade.push(msg("/n_set", vec![
                OscType::Int(h.node),
                OscType::String("amp_slide".into()),
                OscType::Float(rel as f32),
                OscType::String("amp".into()),
                OscType::Float(0.0),
            ]));
            free.push(msg("/n_free", vec![OscType::Int(h.node)]));
        }
        self.send(fade, None);
        self.send(free, Some(now_ms() + rel * 1000.0 + 50.0));
    }

    fn note_off(&mut self, note: u8) {
        self.keys_down.retain(|&n| n != note);
        if self.pedal {
            if !self.pedal_kept.contains(&note) {
                self.pedal_kept.push(note);
            }
        } else {
            self.release_note(note);
        }
    }

    fn all_off(&mut self) {
        let notes: Vec<u8> = self.held.iter().map(|h| h.note).collect();
        for n in notes {
            self.release_note(n);
        }
        self.pedal_kept.clear();
        self.keys_down.clear();
    }

    fn set_on_held(&self, key: &str, value_of: impl Fn(&Held) -> f64) {
        if self.held.is_empty() {
            return;
        }
        let msgs = self.held.iter().map(|h| msg("/n_set", vec![
            OscType::Int(h.node),
            OscType::String(key.into()),
            OscType::Float(value_of(h) as f32),
        ])).collect();
        self.send(msgs, None);
    }

    fn handle(&mut self, bytes: &[u8]) -> Option<(&'static str, u8, u8, u8, i32)> {
        let status = *bytes.first()?;
        let d1 = bytes.get(1).copied().unwrap_or(0);
        let d2 = bytes.get(2).copied().unwrap_or(0);
        match status & 0xF0 {
            0x90 if d2 > 0 => {
                self.keys_down.push(d1);
                self.pedal_kept.retain(|&n| n != d1);
                // Re-striking a pedal-held key: release the old voice first.
                self.release_note(d1);
                self.note_on(d1, d2);
                Some(("on", d1, d2, 0, 0))
            }
            0x80 | 0x90 => {
                self.note_off(d1);
                Some(("off", d1, 0, 0, 0))
            }
            0xB0 => {
                match d1 {
                    64 => {
                        let down = d2 >= 64;
                        if self.pedal && !down {
                            let kept: Vec<u8> = std::mem::take(&mut self.pedal_kept)
                                .into_iter()
                                .filter(|n| !self.keys_down.contains(n))
                                .collect();
                            for n in kept {
                                self.release_note(n);
                            }
                        }
                        self.pedal = down;
                    }
                    1 => {
                        // Mod wheel → filter cutoff (MIDI note scale used by Sonic Pi synths).
                        let c = 40.0 + d2 as f64 / 127.0 * 90.0;
                        self.cutoff = Some(c);
                        self.set_on_held("cutoff", |_| c);
                    }
                    120 | 123 => self.all_off(),
                    _ => {}
                }
                Some(("cc", 0, 0, d1, d2 as i32))
            }
            0xE0 => {
                let raw = ((d2 as i32) << 7 | d1 as i32) - 8192;
                self.bend = raw as f64 / 8192.0 * BEND_RANGE;
                let bend = self.bend;
                self.set_on_held("note", |h| h.note as f64 + bend);
                Some(("bend", 0, 0, 0, raw))
            }
            _ => None,
        }
    }
}

// ── Hub thread ──────────────────────────────────────────────────────────────

enum Cmd {
    Select(Option<String>),
    Quit,
}

pub struct MidiHub {
    tx: Sender<Cmd>,
    player: Arc<Mutex<Player>>,
    devices: Arc<Mutex<Vec<MidiDevice>>>,
    emit: Emit,
    handle: Option<JoinHandle<()>>,
}

type Emit = Arc<dyn Fn(MidiEvent) + Send + Sync>;
type EmitDevices = Arc<dyn Fn(Vec<MidiDevice>) + Send + Sync>;

impl MidiHub {
    pub fn start(out: OscSender, on_event: Emit, on_devices: EmitDevices) -> Result<Self, String> {
        let player = Arc::new(Mutex::new(Player {
            out,
            target: None,
            held: Vec::new(),
            pedal_kept: Vec::new(),
            keys_down: Vec::new(),
            pedal: false,
            bend: 0.0,
            cutoff: None,
            next_node: LIVE_NODE_BASE,
        }));
        let devices: Arc<Mutex<Vec<MidiDevice>>> = Arc::default();
        let (tx, rx) = mpsc::channel::<Cmd>();

        let p = player.clone();
        let devs = devices.clone();
        let emit_for_hub = on_event.clone();
        let handle = thread::Builder::new()
            .name("pistudio-midi".into())
            .spawn(move || {
                let Ok(lister) = MidiInput::new(CLIENT_NAME) else {
                    eprintln!("[midi] could not open MIDI");
                    return;
                };
                let mut selected: Option<String> = None;
                let mut conns: HashMap<String, MidiInputConnection<()>> = HashMap::new();
                loop {
                    // Scan ports, connect wanted ones, drop vanished/unwanted ones.
                    let mut list = Vec::new();
                    for port in lister.ports() {
                        let id = port.id();
                        let name = lister.port_name(&port).unwrap_or_else(|_| id.clone());
                        let wanted = selected.as_ref().is_none_or(|s| *s == id);
                        if wanted && !conns.contains_key(&id)
                            && let Ok(input) = MidiInput::new(CLIENT_NAME)
                        {
                                let pp = p.clone();
                                let emit = on_event.clone();
                                let dev = name.clone();
                                match input.connect(&port, "pistudio-in", move |_, bytes, _| {
                                    let parsed = pp.lock().map(|mut pl| pl.handle(bytes)).ok().flatten();
                                    if let Some((kind, note, velocity, controller, value)) = parsed {
                                        emit(MidiEvent { kind, note, velocity, controller, value, unix_ms: now_ms(), device: dev.clone() });
                                    }
                                }, ()) {
                                    Ok(c) => {
                                        println!("[midi] connected: {name}");
                                        conns.insert(id.clone(), c);
                                    }
                                    Err(e) => eprintln!("[midi] connect {name} failed: {e}"),
                                }
                        }
                        list.push(MidiDevice { connected: conns.contains_key(&id), id, name });
                    }
                    let present: Vec<String> = list.iter().map(|d| d.id.clone()).collect();
                    conns.retain(|id, _| {
                        let keep = present.contains(id) && selected.as_ref().is_none_or(|s| s == id);
                        if !keep {
                            println!("[midi] disconnected: {id}");
                        }
                        keep
                    });
                    for d in &mut list {
                        d.connected = conns.contains_key(&d.id);
                    }
                    {
                        let mut cur = devs.lock().unwrap();
                        if *cur != list {
                            *cur = list.clone();
                            on_devices(list);
                        }
                    }

                    match rx.recv_timeout(RESCAN) {
                        Ok(Cmd::Select(s)) => selected = s,
                        Ok(Cmd::Quit) | Err(RecvTimeoutError::Disconnected) => break,
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                }
                if let Ok(mut pl) = p.lock() {
                    pl.all_off();
                }
                for (_, c) in conns.drain() {
                    c.close();
                }
            })
            .map_err(|e| e.to_string())?;

        Ok(Self { tx, player, devices, emit: emit_for_hub, handle: Some(handle) })
    }

    /// Play a message from the on-screen keyboard / musical typing exactly like hardware input
    /// (same voices, same events to the UI, so it's recorded too).
    pub fn inject(&self, bytes: &[u8], device: &str) {
        let parsed = self.player.lock().ok().and_then(|mut p| p.handle(bytes));
        if let Some((kind, note, velocity, controller, value)) = parsed {
            (self.emit)(MidiEvent { kind, note, velocity, controller, value, unix_ms: now_ms(), device: device.to_string() });
        }
    }

    /// Listen to one input (`Some(id)`) or all (`None`).
    pub fn select(&self, id: Option<String>) {
        let _ = self.tx.send(Cmd::Select(id));
    }

    pub fn devices(&self) -> Vec<MidiDevice> {
        self.devices.lock().unwrap().clone()
    }

    /// What live MIDI plays (None = nothing). Held notes are released when the target changes.
    pub fn set_target(&self, target: Option<LiveTarget>) {
        let mut p = self.player.lock().unwrap();
        let changed = match (&p.target, &target) {
            (Some(a), Some(b)) => a.group != b.group || a.synthdef != b.synthdef || a.bufnum != b.bufnum,
            (None, None) => false,
            _ => true,
        };
        if changed {
            p.all_off();
        }
        p.target = target;
    }
}

impl Drop for MidiHub {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Quit);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}
