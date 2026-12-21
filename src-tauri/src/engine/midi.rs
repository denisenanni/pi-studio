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
    /// Seconds this voice fades out in on release (its own instrument's release).
    rel: f64,
}

struct Player {
    out: OscSender,
    /// What the keys play: one synth per target. Empty = nothing. Shared, so a key press copies nothing.
    targets: Arc<[LiveTarget]>,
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

/// Seconds a target's voice fades out in: its release, in beats, at its tempo.
fn release_for(t: &LiveTarget) -> f64 {
    let beats = t.params.get("release").copied().unwrap_or(0.3);
    (beats * 60.0 / t.bpm.max(1.0)).max(0.02)
}

/// Whether two target lists play the same instruments (what a change of target means).
fn same_targets(a: &[LiveTarget], b: &[LiveTarget]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.group == y.group && x.bus == y.bus && x.synthdef == y.synthdef && x.bufnum == y.bufnum)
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

    fn new(out: OscSender) -> Self {
        Player {
            out,
            targets: Arc::from(Vec::new()),
            held: Vec::new(),
            pedal_kept: Vec::new(),
            keys_down: Vec::new(),
            pedal: false,
            bend: 0.0,
            cutoff: None,
            next_node: LIVE_NODE_BASE,
        }
    }

    /// Replace what the keys play. A changed list releases the notes still held (a note never
    /// keeps sounding on an instrument that is no longer the target).
    fn retarget(&mut self, targets: Vec<LiveTarget>) {
        if !same_targets(&self.targets, &targets) {
            self.all_off();
        }
        self.targets = Arc::from(targets);
    }

    fn note_on(&mut self, note: u8, velocity: u8) {
        let targets = self.targets.clone(); // shared: a clone of the Arc, not of the targets
        for t in targets.iter() {
            self.note_on_one(t, note, velocity);
        }
    }

    fn note_on_one(&mut self, t: &LiveTarget, note: u8, velocity: u8) {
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
        push(&mut args, "release", release_for(t));
        if let Some(c) = self.cutoff {
            push(&mut args, "cutoff", c);
        }
        self.send(vec![msg("/s_new", args)], None);
        self.held.push(Held { node: id, note, rel: release_for(t) });
    }

    fn release_note(&mut self, note: u8) {
        let (gone, keep): (Vec<Held>, Vec<Held>) = self.held.drain(..).partition(|h| h.note == note);
        self.held = keep;
        if gone.is_empty() {
            return;
        }
        let longest = gone.iter().map(|h| h.rel).fold(0.0, f64::max);
        let mut fade = Vec::new();
        let mut free = Vec::new();
        for h in gone {
            fade.push(msg("/n_set", vec![
                OscType::Int(h.node),
                OscType::String("amp_slide".into()),
                OscType::Float(h.rel as f32),
                OscType::String("amp".into()),
                OscType::Float(0.0),
            ]));
            free.push(msg("/n_free", vec![OscType::Int(h.node)]));
        }
        self.send(fade, None);
        self.send(free, Some(now_ms() + longest * 1000.0 + 50.0));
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
        let player = Arc::new(Mutex::new(Player::new(out)));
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

    /// What live MIDI plays: one synth per target (none = silent). See `Player::retarget`.
    pub fn set_target(&self, targets: Vec<LiveTarget>) {
        self.player.lock().unwrap().retarget(targets);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::osc::OscLink;
    use rosc::OscPacket;
    use std::net::UdpSocket;
    use std::time::Instant;

    /// A player whose messages go to the local UDP socket on `port_of_server` (the test reads it).
    fn player_on(port_of_server: u16, targets: Vec<LiveTarget>) -> Player {
        let link = OscLink::connect(port_of_server, |_| {}).unwrap();
        let mut p = Player::new(link.sender().unwrap());
        p.targets = Arc::from(targets);
        p
    }

    fn server() -> (UdpSocket, u16) {
        let s = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = s.local_addr().unwrap().port();
        (s, port)
    }

    /// Every message that arrived (bundles unpacked), after a short wait for the datagrams.
    fn received(s: &UdpSocket) -> Vec<OscMessage> {
        s.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        let mut out = Vec::new();
        let mut buf = [0u8; 65_536];
        while let Ok((n, _)) = s.recv_from(&mut buf) {
            let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
            match packet {
                OscPacket::Bundle(b) => for p in b.content { if let OscPacket::Message(m) = p { out.push(m) } },
                OscPacket::Message(m) => out.push(m),
            }
        }
        out
    }

    fn target(synthdef: &str, group: i32, release_beats: f64) -> LiveTarget {
        LiveTarget { group, bus: 0, synthdef: synthdef.into(), bufnum: None, params: HashMap::from([("release".to_string(), release_beats)]), bpm: 60.0 }
    }

    fn synths(ms: &[OscMessage]) -> Vec<(String, i32)> {
        ms.iter().filter(|m| m.addr == "/s_new").map(|m| match m.args.as_slice() {
            [OscType::String(def), OscType::Int(node), ..] => (def.clone(), *node),
            other => panic!("unexpected /s_new args {other:?}"),
        }).collect()
    }

    /// The fades started by a release: (node, seconds).
    fn fades(ms: &[OscMessage]) -> Vec<(i32, f32)> {
        ms.iter().filter(|m| m.addr == "/n_set" && matches!(m.args.get(1), Some(OscType::String(k)) if k == "amp_slide")).map(|m| match m.args.as_slice() {
            [OscType::Int(node), _, OscType::Float(secs), ..] => (*node, *secs),
            other => panic!("unexpected fade args {other:?}"),
        }).collect()
    }

    fn frees(ms: &[OscMessage]) -> Vec<i32> {
        ms.iter().filter(|m| m.addr == "/n_free").filter_map(|m| match m.args.first() {
            Some(OscType::Int(n)) => Some(*n),
            _ => None,
        }).collect()
    }

    #[test]
    fn a_key_on_two_targets_starts_one_synth_on_each() {
        let (s, port) = server();
        let mut p = player_on(port, vec![target("sonic-pi-beep", 1, 0.3), target("sonic-pi-tb303", 2, 0.3)]);
        p.note_on(60, 100);
        let started = synths(&received(&s));
        assert_eq!(started.iter().map(|(d, _)| d.as_str()).collect::<Vec<_>>(), ["sonic-pi-beep", "sonic-pi-tb303"]);
        assert_ne!(started[0].1, started[1].1, "both synths got the same node");
    }

    #[test]
    fn note_off_ends_the_synths_of_every_target() {
        let (s, port) = server();
        let mut p = player_on(port, vec![target("sonic-pi-beep", 1, 0.3), target("sonic-pi-tb303", 2, 0.3)]);
        p.note_on(60, 100);
        let nodes: Vec<i32> = synths(&received(&s)).into_iter().map(|(_, n)| n).collect();
        p.note_off(60);
        let ms = received(&s);
        let faded: Vec<i32> = fades(&ms).into_iter().map(|(n, _)| n).collect();
        assert_eq!(faded, nodes, "not every synth faded out");
        let mut freed = frees(&ms);
        freed.sort();
        let mut expected = nodes.clone();
        expected.sort();
        assert_eq!(freed, expected, "not every synth was freed");
    }

    #[test]
    fn a_changed_list_of_targets_releases_held_notes_and_the_same_list_does_not() {
        let (s, port) = server();
        let (a, b) = (target("sonic-pi-beep", 1, 0.3), target("sonic-pi-tb303", 2, 0.3));
        let mut p = player_on(port, vec![a.clone()]);
        p.note_on(60, 100);
        let held: Vec<i32> = synths(&received(&s)).into_iter().map(|(_, n)| n).collect();
        p.retarget(vec![a.clone()]);
        assert!(fades(&received(&s)).is_empty(), "the same list released a held note");
        p.retarget(vec![a, b]);
        let faded: Vec<i32> = fades(&received(&s)).into_iter().map(|(n, _)| n).collect();
        assert_eq!(faded, held, "adding a target did not release the held note");
    }

    #[test]
    fn a_changed_output_bus_releases_held_notes() {
        let (s, port) = server();
        let a = target("sonic-pi-beep", 1, 0.3);
        let mut moved = a.clone();
        moved.bus = 5; // same group and instrument, another output
        let mut p = player_on(port, vec![a]);
        p.note_on(60, 100);
        let held: Vec<i32> = synths(&received(&s)).into_iter().map(|(_, n)| n).collect();
        p.retarget(vec![moved]);
        let faded: Vec<i32> = fades(&received(&s)).into_iter().map(|(n, _)| n).collect();
        assert_eq!(faded, held, "the held note kept sounding on the old output");
    }

    #[test]
    fn each_target_fades_with_its_own_release_time() {
        let (s, port) = server();
        let mut p = player_on(port, vec![target("sonic-pi-beep", 1, 0.3), target("sonic-pi-tb303", 2, 2.0)]);
        p.note_on(60, 100);
        let started = synths(&received(&s));
        p.note_off(60);
        let ms = received(&s);
        let secs = |node: i32| fades(&ms).into_iter().find(|(n, _)| *n == node).map(|(_, s)| s).unwrap();
        assert!((secs(started[0].1) - 0.3).abs() < 1e-4, "beep faded in {} s", secs(started[0].1));
        assert!((secs(started[1].1) - 2.0).abs() < 1e-4, "tb303 faded in {} s", secs(started[1].1));
    }

    /// Keys keep working when a target's messages cannot be delivered: the note path returns at
    /// once for every key, and no key blocks on a send.
    #[test]
    fn keys_do_not_wait_for_a_server_that_is_not_there() {
        let (s, port) = server();
        drop(s); // nothing listens on this port any more
        let mut p = player_on(port, vec![target("sonic-pi-beep", 1, 0.3), target("sonic-pi-tb303", 2, 0.3)]);
        let t = Instant::now();
        for n in 60..110 {
            p.note_on(n, 100);
            p.note_off(n);
        }
        assert!(t.elapsed() < Duration::from_secs(2), "50 keys took {:?}", t.elapsed());
        assert_eq!(p.held.len(), 0, "a key stayed held after its note off");
    }
}
