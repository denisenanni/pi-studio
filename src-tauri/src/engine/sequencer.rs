//! Arrangement sequencer: a dedicated thread that turns the project's regions into timetagged
//! OSC bundles a little ahead of time. Running here (not in the webview) keeps timing exact no
//! matter what the UI is doing or whether the window is in the background.
//!
//! The frontend sends a [`Snapshot`] (what to play: tracks, regions, patterns, resolved node/bus
//! ids) whenever the project changes; this thread decides *when*. Each playback run gets its own
//! group per track, so Stop frees exactly the notes of that run — including bundles still queued
//! inside scsynth (their `/s_new` targets a group that no longer exists).

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rosc::{OscMessage, OscType};
use serde::{Deserialize, Serialize};

use super::osc::{msg, OscSender};

/// Where the sequencer's bundles go: scsynth in the app, a capture in tests.
pub trait BundleSink: Send {
    fn send_bundle(&self, msgs: Vec<OscMessage>, at_unix_ms: Option<f64>) -> Result<(), String>;
}

impl BundleSink for OscSender {
    fn send_bundle(&self, msgs: Vec<OscMessage>, at_unix_ms: Option<f64>) -> Result<(), String> {
        OscSender::send_bundle(self, msgs, at_unix_ms)
    }
}

/// Wall clock in unix ms (injectable so tests can drive time).
pub type Clock = Box<dyn Fn() -> f64 + Send>;

const TICK: Duration = Duration::from_millis(10);
const LOOKAHEAD_MS: f64 = 200.0;
const START_DELAY_MS: f64 = 40.0;
const EPS: f64 = 1e-9;

/// Run groups and note nodes use ranges the frontend never touches.
const RUN_GROUP_BASE: i32 = 200_000;
const RUN_GROUP_MAX: i32 = 299_999;
const NOTE_NODE_BASE: i32 = 1_000_000;
const NOTE_NODE_MAX: i32 = 1_900_000_000;

// ── Snapshot (sent by the frontend) ─────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub bpm: f64,
    pub beats_per_bar: f64,
    pub length_bars: f64,
    /// `[start, end]` in bars when the cycle is on.
    pub cycle: Option<[f64; 2]>,
    pub tracks: Vec<SnapTrack>,
    /// Click on every beat when present (metronome on).
    #[serde(default)]
    pub metronome: Option<SnapMetronome>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapMetronome {
    pub group: i32,
    pub bus: i32,
    pub synthdef: String,
    pub bufnum: i32,
}

/// Run-group key for the metronome (tracks use their ids).
const METRONOME_ID: &str = "__metronome";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapTrack {
    pub id: String,
    pub audible: bool,
    /// scsynth group the track's sounds live in, and the bus they write to.
    pub group: i32,
    pub bus: i32,
    /// Instrument: `sonic-pi-<synth>` for synth tracks, or the sample player synthdef.
    pub synthdef: String,
    /// Sample tracks: the buffer to play (absent for synth tracks).
    pub bufnum: Option<i32>,
    #[serde(default)]
    pub params: HashMap<String, f64>,
    #[serde(default)]
    pub rrand: HashMap<String, [f64; 2]>,
    pub regions: Vec<SnapRegion>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapRegion {
    pub start_bar: f64,
    pub length_bars: f64,
    /// Bars into the pattern where the region starts (after a split).
    #[serde(default)]
    pub pattern_offset: f64,
    pub pattern_bars: f64,
    pub steps: u32,
    #[serde(default)]
    pub notes: Vec<SnapNote>,
    /// Sample tracks: step indices that trigger, with per-step params.
    #[serde(default)]
    pub hits: Vec<SnapHit>,
    /// Code regions: the notes the code makes, each at its own bar (see `SnapTimed`).
    #[serde(default)]
    pub timed: Vec<SnapTimed>,
}

/// A note made by a code region. `offset_bars` counts from the region's start; the params are
/// complete (envelope in beats, as the frontend's expansion gives them) and are sent as they are.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapTimed {
    pub offset_bars: f64,
    pub synthdef: String,
    pub note: f64,
    #[serde(default)]
    pub params: HashMap<String, f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapNote {
    pub step: u32,
    pub note: f64,
    pub duration: f64, // steps
    pub velocity: f64,
    #[serde(default)]
    pub params: HashMap<String, f64>,
    #[serde(default)]
    pub rrand: HashMap<String, [f64; 2]>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapHit {
    pub step: u32,
    #[serde(default)]
    pub params: HashMap<String, f64>,
    #[serde(default)]
    pub rrand: HashMap<String, [f64; 2]>,
    /// The player this hit uses (Sonic Pi's choice for its call); the track's synthdef when absent.
    #[serde(default)]
    pub synthdef: Option<String>,
    /// Loop stretch and pitch, when the rate is a random draw: multiplies the draw (as beat_stretch does in Sonic Pi).
    #[serde(default)]
    pub rate_factor: Option<f64>,
}

// ── Transport events (to the frontend) ──────────────────────────────────────

/// "At `unix_ms` the song is at `bar`" — the playhead is computed from these, no polling.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportEvent {
    pub playing: bool,
    pub run: u64,
    pub unix_ms: f64,
    pub bar: f64,
    pub bar_ms: f64,
}

// ── Thread & commands ───────────────────────────────────────────────────────

enum Cmd {
    Play { from_bar: f64, count_in: f64, snapshot: Snapshot, start_at: Option<f64> },
    Update(Snapshot),
    Stop,
    Quit,
}

pub struct Sequencer {
    tx: Sender<Cmd>,
    handle: Option<JoinHandle<()>>,
}

impl Sequencer {
    pub fn start<F>(out: OscSender, on_event: F) -> Self
    where
        F: Fn(TransportEvent) + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<Cmd>();
        let handle = thread::Builder::new()
            .name("pistudio-sequencer".into())
            .spawn(move || {
                let mut st = State::new(Box::new(out), Box::new(on_event), Box::new(now_ms), now_ms() as u64);
                loop {
                    match rx.recv_timeout(TICK) {
                        Ok(Cmd::Play { from_bar, count_in, snapshot, start_at }) => st.play(from_bar, count_in, snapshot, start_at),
                        Ok(Cmd::Update(s)) => st.update(s),
                        Ok(Cmd::Stop) => st.stop(),
                        Ok(Cmd::Quit) | Err(RecvTimeoutError::Disconnected) => {
                            st.stop();
                            break;
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    st.tick();
                }
            })
            .expect("spawn sequencer thread");
        Self { tx, handle: Some(handle) }
    }

    /// Start at `from_bar`; with `count_in` > 0, start that many bars earlier with only the
    /// metronome sounding (regions stay silent until `from_bar`). `start_at` (unix ms) pins the
    /// exact moment `from_bar` sounds (bounce); default: a few ms from now.
    pub fn play(&self, from_bar: f64, count_in: f64, snapshot: Snapshot, start_at: Option<f64>) {
        let _ = self.tx.send(Cmd::Play { from_bar, count_in, snapshot, start_at });
    }
    pub fn update(&self, snapshot: Snapshot) {
        let _ = self.tx.send(Cmd::Update(snapshot));
    }
    pub fn stop(&self) {
        let _ = self.tx.send(Cmd::Stop);
    }
}

impl Drop for Sequencer {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Quit);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

// ── Scheduling state ────────────────────────────────────────────────────────

struct State {
    out: Box<dyn BundleSink>,
    clock: Clock,
    emit: Box<dyn Fn(TransportEvent) + Send>,
    /// Shared, so a tick copies a pointer rather than the whole song (code regions can hold many notes).
    snap: Option<Arc<Snapshot>>,
    playing: bool,
    run: u64,
    cursor_bar: f64,
    cursor_ms: f64,
    /// Per-track run group for the current run: track id → (parent group, run group).
    /// If a track's parent group changes (deleted + restored via undo), a new run group is made.
    run_groups: HashMap<String, (i32, i32)>,
    /// Regions stay silent before this bar (count-in: only the metronome plays).
    silent_until: f64,
    /// Groups of earlier runs that ended naturally; freed at the next Play/Stop.
    stale_groups: Vec<i32>,
    next_group: i32,
    next_node: i32,
    rng: u64,
}

/// Run numbers count up for the whole app, not per sequencer: a restarted engine must not hand the
/// UI a number it has already passed (the UI drops events from older runs). Bounces take numbers
/// too, so the numbers the live UI sees can have gaps; nothing may assume they are consecutive.
static RUN_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_run() -> u64 {
    RUN_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}

pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

impl State {
    fn new(out: Box<dyn BundleSink>, emit: Box<dyn Fn(TransportEvent) + Send>, clock: Clock, seed: u64) -> Self {
        Self {
            out,
            clock,
            emit,
            snap: None,
            playing: false,
            run: 0,
            cursor_bar: 0.0,
            cursor_ms: 0.0,
            run_groups: HashMap::new(),
            silent_until: 0.0,
            stale_groups: Vec::new(),
            next_group: RUN_GROUP_BASE,
            next_node: NOTE_NODE_BASE,
            rng: seed | 1,
        }
    }

    fn bar_ms(s: &Snapshot) -> f64 {
        s.beats_per_bar * 60_000.0 / s.bpm.max(1.0)
    }

    fn alloc_group(&mut self) -> i32 {
        let id = self.next_group;
        self.next_group = if id >= RUN_GROUP_MAX { RUN_GROUP_BASE } else { id + 1 };
        id
    }

    fn alloc_node(&mut self) -> i32 {
        let id = self.next_node;
        self.next_node = if id >= NOTE_NODE_MAX { NOTE_NODE_BASE } else { id + 1 };
        id
    }

    fn rand01(&mut self) -> f64 {
        // xorshift64*
        self.rng ^= self.rng >> 12;
        self.rng ^= self.rng << 25;
        self.rng ^= self.rng >> 27;
        (self.rng.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn send_now(&self, msgs: Vec<OscMessage>) {
        let _ = self.out.send_bundle(msgs, None);
    }

    /// Create run groups for tracks that don't have one yet in this run.
    fn ensure_run_groups(&mut self) {
        let Some(snap) = self.snap.clone() else { return };
        let mut wanted: Vec<(String, i32)> = snap.tracks.iter().map(|t| (t.id.clone(), t.group)).collect();
        if let Some(m) = &snap.metronome {
            wanted.push((METRONOME_ID.to_string(), m.group));
        }
        // Forget tracks that are gone (their parent group — and our run group in it — was freed).
        self.run_groups.retain(|id, _| wanted.iter().any(|(w, _)| w == id));
        let mut msgs = Vec::new();
        for (id, parent) in wanted {
            let fresh = self.run_groups.get(&id).is_none_or(|(p, _)| *p != parent);
            if fresh {
                let g = self.alloc_group();
                msgs.push(msg("/g_new", vec![OscType::Int(g), OscType::Int(0), OscType::Int(parent)]));
                self.run_groups.insert(id, (parent, g));
            }
        }
        self.send_now(msgs);
    }

    fn free_groups(&mut self, groups: Vec<i32>) {
        if groups.is_empty() {
            return;
        }
        let msgs = groups.into_iter().map(|g| msg("/n_free", vec![OscType::Int(g)])).collect();
        self.send_now(msgs);
    }

    fn play(&mut self, from_bar: f64, count_in: f64, snapshot: Snapshot, start_at: Option<f64>) {
        self.stop_silently();
        self.snap = Some(Arc::new(snapshot));
        self.run = next_run();
        self.playing = true;
        self.silent_until = from_bar.max(0.0);
        self.cursor_bar = self.silent_until - count_in.max(0.0);
        self.cursor_ms = start_at.unwrap_or_else(|| (self.clock)() + START_DELAY_MS);
        self.ensure_run_groups();
        self.emit_position(self.cursor_ms, self.cursor_bar);
        self.tick();
    }

    fn update(&mut self, snapshot: Snapshot) {
        let tempo_changed = self.snap.as_ref().map(|s| (Self::bar_ms(s) - Self::bar_ms(&snapshot)).abs() > 1e-6).unwrap_or(false);
        self.snap = Some(Arc::new(snapshot));
        if self.playing {
            self.ensure_run_groups();
            if tempo_changed {
                // New anchor so the playhead follows the new tempo from the scheduling cursor on.
                self.emit_position(self.cursor_ms, self.cursor_bar);
            }
        }
    }

    fn stop_silently(&mut self) {
        self.playing = false;
        let mut groups: Vec<i32> = self.run_groups.drain().map(|(_, (_, g))| g).collect();
        groups.append(&mut self.stale_groups);
        self.free_groups(groups);
    }

    fn stop(&mut self) {
        let was = self.playing;
        self.stop_silently();
        if was {
            (self.emit)(TransportEvent { playing: false, run: self.run, unix_ms: (self.clock)(), bar: self.cursor_bar, bar_ms: 0.0 });
        }
    }

    fn emit_position(&self, unix_ms: f64, bar: f64) {
        let bar_ms = self.snap.as_deref().map(Self::bar_ms).unwrap_or(2000.0);
        (self.emit)(TransportEvent { playing: true, run: self.run, unix_ms, bar, bar_ms });
    }

    fn tick(&mut self) {
        if !self.playing {
            return;
        }
        let Some(snap) = self.snap.clone() else { return };
        let bar_ms = Self::bar_ms(&snap);
        let horizon = (self.clock)() + LOOKAHEAD_MS;
        let mut bundles: Vec<(f64, OscMessage)> = Vec::new();

        let mut guard = 0;
        while self.cursor_ms < horizon && guard < 64 {
            guard += 1;
            let cycle = snap.cycle.filter(|[a, b]| b > a && self.cursor_bar < b - EPS);
            let limit = cycle.map(|[_, b]| b).unwrap_or(snap.length_bars);
            let horizon_bar = self.cursor_bar + (horizon - self.cursor_ms) / bar_ms;
            let seg_end = limit.min(horizon_bar);

            if seg_end > self.cursor_bar {
                self.collect(&snap, self.cursor_bar, seg_end, self.cursor_ms, bar_ms, &mut bundles);
                self.collect_clicks(&snap, self.cursor_bar, seg_end, self.cursor_ms, bar_ms, &mut bundles);
                self.cursor_ms += (seg_end - self.cursor_bar) * bar_ms;
                self.cursor_bar = seg_end;
            }

            if self.cursor_bar >= limit - EPS {
                if let Some([start, _]) = cycle {
                    self.cursor_bar = start;
                    self.emit_position(self.cursor_ms, start);
                } else {
                    // End of song: send what's left; let the last notes ring out.
                    self.flush(bundles);
                    self.playing = false;
                    let groups: Vec<i32> = self.run_groups.drain().map(|(_, (_, g))| g).collect();
                    self.stale_groups.extend(groups);
                    (self.emit)(TransportEvent { playing: false, run: self.run, unix_ms: self.cursor_ms, bar: limit, bar_ms });
                    return;
                }
            }
        }
        self.flush(bundles);
    }

    fn flush(&self, mut events: Vec<(f64, OscMessage)>) {
        if events.is_empty() {
            return;
        }
        events.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut i = 0;
        while i < events.len() {
            let t = events[i].0;
            let mut j = i;
            let mut msgs = Vec::new();
            while j < events.len() && (events[j].0 - t).abs() < 0.05 {
                msgs.push(events[j].1.clone());
                j += 1;
            }
            let _ = self.out.send_bundle(msgs, Some(t));
            i = j;
        }
    }

    /// Collect events in song range [from_bar, to_bar), where from_bar happens at `from_ms`.
    fn collect(&mut self, snap: &Snapshot, from_bar: f64, to_bar: f64, from_ms: f64, bar_ms: f64, out: &mut Vec<(f64, OscMessage)>) {
        let beat_sec = 60.0 / snap.bpm.max(1.0);
        for t in &snap.tracks {
            if !t.audible {
                continue;
            }
            let Some(&(_, group)) = self.run_groups.get(&t.id) else { continue };
            for r in &t.regions {
                let r_end = r.start_bar + r.length_bars;
                // Timed notes: each fires in the window that holds its bar. The windows of one song
                // partition time (each starts where the last ended), so a note on a boundary fires once,
                // and a late tick, which just covers a longer window, neither drops nor repeats one.
                // Synth tracks only: a sample track has no synth to play a note with.
                for e in r.timed.iter().filter(|_| t.bufnum.is_none()) {
                    let at_bar = r.start_bar + e.offset_bars;
                    if at_bar < from_bar || at_bar >= to_bar || at_bar < r.start_bar || at_bar >= r_end {
                        continue;
                    }
                    if at_bar < self.silent_until - EPS {
                        continue;
                    }
                    let at = from_ms + (at_bar - from_bar) * bar_ms;
                    let m = self.timed_msg(t, e, beat_sec, group);
                    out.push((at, m));
                }
                let lo = from_bar.max(r.start_bar);
                let hi = to_bar.min(r_end);
                if hi <= lo + EPS / 2.0 || r.steps == 0 || r.pattern_bars <= 0.0 {
                    continue;
                }
                let step_bars = r.pattern_bars / r.steps as f64;
                let origin = r.start_bar - r.pattern_offset;
                let k_first = ((lo - origin) / step_bars - EPS).ceil() as i64;
                let k_end = ((hi - origin) / step_bars - EPS).ceil() as i64;
                let steps = r.steps as i64;

                for k in k_first..k_end {
                    let step_bar = origin + k as f64 * step_bars;
                    if step_bar < self.silent_until - EPS {
                        continue;
                    }
                    let at = from_ms + (step_bar - from_bar) * bar_ms;
                    let local = k.rem_euclid(steps) as u32;
                    if t.bufnum.is_none() {
                        for n in r.notes.iter().filter(|n| n.step == local) {
                            let max_bars = r_end - step_bar; // notes are cut at the region end
                            let dur_beats = (n.duration * step_bars).min(max_bars) * bar_ms / 1000.0 / beat_sec;
                            let m = self.synth_msg(t, n, dur_beats, beat_sec, group);
                            out.push((at, m));
                        }
                    } else {
                        for h in r.hits.iter().filter(|h| h.step == local) {
                            let m = self.sample_msg(t, h, beat_sec, group);
                            out.push((at, m));
                        }
                    }
                }
            }
        }
    }

    /// Metronome clicks on every beat in [from_bar, to_bar); beat 1 accented.
    fn collect_clicks(&mut self, snap: &Snapshot, from_bar: f64, to_bar: f64, from_ms: f64, bar_ms: f64, out: &mut Vec<(f64, OscMessage)>) {
        let Some(m) = &snap.metronome else { return };
        let Some(&(_, group)) = self.run_groups.get(METRONOME_ID) else { return };
        let beats = snap.beats_per_bar.max(1.0);
        let first = (from_bar * beats - EPS).ceil() as i64;
        let end = (to_bar * beats - EPS).ceil() as i64;
        for b in first..end {
            let bar = b as f64 / beats;
            let downbeat = b.rem_euclid(beats as i64) == 0;
            let id = self.alloc_node();
            let args = vec![
                OscType::String(m.synthdef.clone()),
                OscType::Int(id),
                OscType::Int(0),
                OscType::Int(group),
                OscType::String("buf".into()),
                OscType::Int(m.bufnum),
                OscType::String("out_bus".into()),
                OscType::Int(m.bus),
                OscType::String("amp".into()),
                OscType::Float(if downbeat { 0.9 } else { 0.5 }),
                OscType::String("rate".into()),
                OscType::Float(if downbeat { 1.5 } else { 1.0 }),
            ];
            out.push((from_ms + (bar - from_bar) * bar_ms, msg("/s_new", args)));
        }
    }

    fn resolve(&mut self, fixed: &[&HashMap<String, f64>], rr: &[&HashMap<String, [f64; 2]>]) -> HashMap<String, f64> {
        let mut out = HashMap::new();
        for p in fixed {
            for (k, v) in p.iter() {
                out.insert(k.clone(), *v);
            }
        }
        for r in rr {
            for (k, [lo, hi]) in r.iter() {
                let v = lo + self.rand01() * (hi - lo);
                out.insert(k.clone(), v);
            }
        }
        out
    }

    fn synth_msg(&mut self, t: &SnapTrack, n: &SnapNote, dur_beats: f64, beat_sec: f64, group: i32) -> OscMessage {
        let mut params = self.resolve(&[&t.params, &n.params], &[&t.rrand, &n.rrand]);
        let amp = params.remove("amp").unwrap_or(1.0) * n.velocity;
        params.remove("note");
        params.remove("out_bus");
        let (attack, sustain, release) = note_envelope(&params, dur_beats);
        params.insert("attack".into(), attack);
        params.insert("sustain".into(), sustain);
        params.insert("release".into(), release);

        let id = self.alloc_node();
        let mut args = vec![
            OscType::String(t.synthdef.clone()),
            OscType::Int(id),
            OscType::Int(0),
            OscType::Int(group),
            OscType::String("note".into()),
            OscType::Float(n.note as f32),
            OscType::String("amp".into()),
            OscType::Float(amp as f32),
            OscType::String("out_bus".into()),
            OscType::Int(t.bus),
        ];
        push_params(&mut args, &params, beat_sec);
        msg("/s_new", args)
    }

    fn timed_msg(&mut self, t: &SnapTrack, e: &SnapTimed, beat_sec: f64, group: i32) -> OscMessage {
        let mut params = self.resolve(&[&e.params], &[]);
        params.remove("note");
        params.remove("out_bus");
        let id = self.alloc_node();
        let mut args = vec![
            OscType::String(e.synthdef.clone()),
            OscType::Int(id),
            OscType::Int(0),
            OscType::Int(group),
            OscType::String("note".into()),
            OscType::Float(e.note as f32),
            OscType::String("out_bus".into()),
            OscType::Int(t.bus),
        ];
        push_params(&mut args, &params, beat_sec);
        msg("/s_new", args)
    }

    fn sample_msg(&mut self, t: &SnapTrack, h: &SnapHit, beat_sec: f64, group: i32) -> OscMessage {
        let mut params = self.resolve(&[&t.params, &h.params], &[&t.rrand, &h.rrand]);
        params.remove("buf");
        params.remove("out_bus");
        if let Some(f) = h.rate_factor {
            let drawn = params.get("rate").copied().unwrap_or(1.0);
            params.insert("rate".into(), drawn * f);
        }
        let id = self.alloc_node();
        let mut args = vec![
            OscType::String(h.synthdef.clone().unwrap_or_else(|| t.synthdef.clone())),
            OscType::Int(id),
            OscType::Int(0),
            OscType::Int(group),
            OscType::String("buf".into()),
            OscType::Int(t.bufnum.unwrap_or(0)),
            OscType::String("out_bus".into()),
            OscType::Int(t.bus),
        ];
        push_params(&mut args, &params, beat_sec);
        msg("/s_new", args)
    }
}

/// Sonic Pi time params are in beats; scsynth wants seconds.
fn is_beat_param(k: &str) -> bool {
    matches!(k, "attack" | "decay" | "sustain" | "release") || k.ends_with("_slide")
}

fn push_params(args: &mut Vec<OscType>, params: &HashMap<String, f64>, beat_sec: f64) {
    for (k, v) in params {
        let v = if is_beat_param(k) { v * beat_sec } else { *v };
        args.push(OscType::String(k.clone()));
        args.push(OscType::Float(v as f32));
    }
}

/// Envelope (attack, sustain, release) in beats for a note of `dur_beats`.
/// Same rule as the frontend's `noteEnvelope` (and the `.rb` export):
/// - no release set → release = note length (plucked decay over the note)
/// - release set    → sustain fills the note length (minus attack/decay), release follows
/// - an explicit `sustain` wins.
pub fn note_envelope(params: &HashMap<String, f64>, dur_beats: f64) -> (f64, f64, f64) {
    let attack = params.get("attack").copied().unwrap_or(0.0);
    let decay = params.get("decay").copied().unwrap_or(0.0);
    match params.get("release") {
        None => (attack, params.get("sustain").copied().unwrap_or(0.0), dur_beats),
        Some(&release) => {
            let sustain = params.get("sustain").copied().unwrap_or((dur_beats - attack - decay).max(0.0));
            (attack, sustain, release)
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// One message as sent: the bundle's timetag (None = immediately) and the message.
    pub type Sent = Arc<Mutex<Vec<(Option<f64>, OscMessage)>>>;

    struct Capture(Sent);
    impl BundleSink for Capture {
        fn send_bundle(&self, msgs: Vec<OscMessage>, at: Option<f64>) -> Result<(), String> {
            self.0.lock().unwrap().extend(msgs.into_iter().map(|m| (at, m)));
            Ok(())
        }
    }

    /// The sequencer state driven by a fake clock, capturing everything it sends.
    pub struct Harness {
        st: State,
        now: Arc<Mutex<f64>>,
        pub sent: Sent,
        pub events: Arc<Mutex<Vec<TransportEvent>>>,
    }

    impl Harness {
        pub fn new(seed: u64) -> Self {
            let now = Arc::new(Mutex::new(0.0));
            let sent: Sent = Arc::default();
            let events: Arc<Mutex<Vec<TransportEvent>>> = Arc::default();
            let (n, e) = (now.clone(), events.clone());
            let st = State::new(
                Box::new(Capture(sent.clone())),
                Box::new(move |ev| e.lock().unwrap().push(ev)),
                Box::new(move || *n.lock().unwrap()),
                seed,
            );
            Self { st, now, sent, events }
        }
        /// Play `snap` from `from_bar` with the first bar sounding at unix ms `t0`. The clock is set
        /// 150 ms earlier (like a bounce's lead time), so `t0` only holds if `start_at` is honoured.
        pub fn play(&mut self, snap: Snapshot, from_bar: f64, count_in: f64, t0: f64) {
            *self.now.lock().unwrap() = t0 - 150.0;
            self.st.play(from_bar, count_in, snap, Some(t0));
        }
        /// Advance the clock in 10 ms ticks (like the real thread) up to `until` ms.
        pub fn run_until(&mut self, until: f64) {
            loop {
                let t = *self.now.lock().unwrap() + 10.0;
                if t > until { break; }
                *self.now.lock().unwrap() = t;
                self.st.tick();
            }
        }
        pub fn stop(&mut self) { self.st.stop(); }
        /// Replace the song while it plays (what `transport_update` does after an edit).
        pub fn update(&mut self, snap: Snapshot) { self.st.update(snap); }
        pub fn playing(&self) -> bool { self.st.playing }
        /// Every /s_new with its timetag, in time order.
        pub fn notes(&self) -> Vec<Played> {
            let mut v: Vec<Played> = self.sent.lock().unwrap().iter()
                .filter(|(_, m)| m.addr == "/s_new")
                .map(|(at, m)| Played::from(at.unwrap_or(f64::NAN), m)).collect();
            v.sort_by(|a, b| a.at.total_cmp(&b.at).then(a.synthdef.cmp(&b.synthdef)));
            v
        }
        pub fn sent_with(&self, addr: &str) -> Vec<OscMessage> {
            self.sent.lock().unwrap().iter().filter(|(_, m)| m.addr == addr).map(|(_, m)| m.clone()).collect()
        }
    }

    /// A decoded /s_new: when, which synthdef, into which group, and its named params.
    #[derive(Debug, Clone)]
    pub struct Played { pub at: f64, pub synthdef: String, pub group: i32, pub params: HashMap<String, f64> }
    impl Played {
        fn from(at: f64, m: &OscMessage) -> Self {
            let synthdef = match &m.args[0] { OscType::String(s) => s.clone(), _ => String::new() };
            let group = match m.args[3] { OscType::Int(g) => g, _ => -1 };
            let mut params = HashMap::new();
            for kv in m.args[4..].chunks(2) {
                if let [OscType::String(k), v] = kv {
                    let v = match v { OscType::Float(f) => *f as f64, OscType::Int(i) => *i as f64, _ => f64::NAN };
                    params.insert(k.clone(), v);
                }
            }
            Self { at, synthdef, group, params }
        }
        pub fn p(&self, k: &str) -> f64 { self.params.get(k).copied().unwrap_or(f64::NAN) }
        pub fn is_click(&self) -> bool { self.p("buf") == 1.0 && self.p("out_bus") == 18.0 } // elec_tick → sum bus
    }

    pub fn demo() -> Snapshot { serde_json::from_str(include_str!("../../tests/fixtures/demo.snapshot.json")).unwrap() }
    fn demo_metronome() -> Snapshot { serde_json::from_str(include_str!("../../tests/fixtures/demo-metronome.snapshot.json")).unwrap() }

    const T0: f64 = 1_000_000.0;
    /// (time offset from T0 in ms, synthdef, MIDI note or sample buffer)
    fn summary(notes: &[Played], before: f64) -> Vec<(i64, String, i64)> {
        notes.iter().filter(|n| n.at < before && !n.is_click())
            .map(|n| ((n.at - T0).round() as i64, n.synthdef.clone(), if n.params.contains_key("note") { n.p("note") as i64 } else { n.p("buf") as i64 }))
            .collect()
    }
    /// Hand-derived from demo.ts: kick on every beat; the one-bar bassline (steps 0 3 6 8 11 12 14).
    fn expected_two_bars(ms_per_step: f64) -> Vec<(i64, String, i64)> {
        let mut v: Vec<(i64, String, i64)> = Vec::new();
        for bar in 0..2 {
            for beat in 0..4 { v.push((((bar * 16 + beat * 4) as f64 * ms_per_step).round() as i64, "sonic-pi-basic_stereo_player".into(), 0)); }
            for (step, note) in [(0, 36), (3, 36), (6, 39), (8, 36), (11, 43), (12, 41), (14, 39)] {
                v.push((((bar * 16 + step) as f64 * ms_per_step).round() as i64, "sonic-pi-tb303".into(), note));
            }
        }
        v.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        v
    }

    #[test]
    fn envelope_rules() {
        let mut p = HashMap::new();
        assert_eq!(note_envelope(&p, 1.0), (0.0, 0.0, 1.0));
        p.insert("release".into(), 0.2);
        assert_eq!(note_envelope(&p, 1.0), (0.0, 1.0, 0.2));
        p.insert("sustain".into(), 0.5);
        assert_eq!(note_envelope(&p, 1.0), (0.0, 0.5, 0.2));
    }

    #[test]
    fn demo_first_two_bars_play_the_right_notes_at_the_right_times() {
        let mut h = Harness::new(1);
        h.play(demo(), 0.0, 0.0, T0);
        h.run_until(T0 + 4_000.0);
        // 120 BPM: a 16th note is 125 ms; hats start at bar 3 and the lead at bar 5, so not yet.
        assert_eq!(summary(&h.notes(), T0 + 4_000.0), expected_two_bars(125.0));
    }

    #[test]
    fn tempo_scales_every_time() {
        let mut snap = demo();
        snap.bpm = 90.0;
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 5_400.0);
        assert_eq!(summary(&h.notes(), T0 + 16.0 * 2.0 * 1000.0 / 6.0), expected_two_bars(1000.0 / 6.0)); // 16th @90 = 166.7 ms
    }

    #[test]
    fn start_at_pins_the_first_note_exactly() {
        let mut h = Harness::new(1);
        h.play(demo(), 0.0, 0.0, T0);
        h.run_until(T0 + 100.0);
        assert_eq!(h.notes()[0].at, T0);
    }

    #[test]
    fn cycle_wraps_without_double_or_missing_notes() {
        let mut snap = demo();
        snap.cycle = Some([0.0, 1.0]);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 6_000.0);
        let kicks: Vec<i64> = h.notes().iter().filter(|n| n.p("buf") == 0.0).map(|n| (n.at - T0).round() as i64).filter(|t| *t < 6_000).collect();
        assert_eq!(kicks, (0..12).map(|k| k * 500).collect::<Vec<_>>()); // every beat, 3 passes of 1 bar
        let wraps: Vec<i64> = h.events.lock().unwrap().iter().filter(|e| e.playing && e.bar == 0.0).map(|e| (e.unix_ms - T0).round() as i64).collect();
        assert_eq!(&wraps[..3], &[0, 2_000, 4_000]); // start + a position event at each wrap
    }

    #[test]
    fn count_in_plays_only_clicks_before_the_start_bar() {
        let mut h = Harness::new(1);
        h.play(demo_metronome(), 0.0, 1.0, T0);
        h.run_until(T0 + 3_000.0);
        let notes = h.notes();
        let clicks: Vec<i64> = notes.iter().filter(|n| n.is_click() && n.at < T0 + 2_000.0).map(|n| (n.at - T0).round() as i64).collect();
        assert_eq!(clicks, vec![0, 500, 1_000, 1_500]);
        let first_note = notes.iter().find(|n| !n.is_click()).unwrap();
        assert_eq!(first_note.at, T0 + 2_000.0); // the song starts after one bar of clicks
        assert_eq!(notes.iter().filter(|n| n.is_click() && (n.p("amp") - 0.9).abs() < 1e-6).count(), 2); // accented downbeats
    }

    #[test]
    fn count_in_keeps_the_bar_before_the_start_silent() {
        // From bar 3 with one bar of count-in: bar 2 (which has kick and bass) only clicks.
        let mut h = Harness::new(1);
        h.play(demo_metronome(), 2.0, 1.0, T0);
        h.run_until(T0 + 3_000.0);
        let notes = h.notes();
        assert!(notes.iter().filter(|n| n.at < T0 + 2_000.0).all(Played::is_click));
        assert!(notes.iter().any(|n| !n.is_click() && n.at == T0 + 2_000.0)); // bar 3 starts on time
    }

    #[test]
    fn metronome_only_when_the_snapshot_has_one() {
        let mut h = Harness::new(1);
        h.play(demo(), 0.0, 0.0, T0);
        h.run_until(T0 + 4_000.0);
        assert!(!h.notes().iter().any(Played::is_click));
        let mut m = Harness::new(1);
        m.play(demo_metronome(), 0.0, 0.0, T0);
        m.run_until(T0 + 4_000.0);
        assert_eq!(m.notes().iter().filter(|n| n.is_click() && n.at < T0 + 4_000.0).count(), 8); // one per beat, 2 bars
    }

    #[test]
    fn a_bounce_never_plays_the_click_and_ends_at_its_range() {
        let snap = super::super::bounce::bounce_snapshot(demo_metronome(), 2.0);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 8_000.0);
        let notes = h.notes();
        assert!(!notes.iter().any(Played::is_click));
        assert!(notes.iter().all(|n| n.at < T0 + 4_000.0));
        assert!(!h.playing());
    }

    #[test]
    fn end_of_song_stops_and_reports_the_end_time() {
        let mut snap = demo();
        snap.cycle = None;
        snap.length_bars = 2.0;
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 6_000.0);
        assert!(!h.playing());
        let last = h.events.lock().unwrap().last().cloned().unwrap();
        assert!(!last.playing);
        assert_eq!(last.unix_ms, T0 + 4_000.0);
        assert!(h.notes().iter().all(|n| n.at < T0 + 4_000.0));
    }

    /// The UI ignores transport events from runs older than the newest it has seen. A restarted
    /// engine is a new sequencer, so its runs must still count up from where the old one stopped.
    #[test]
    fn run_numbers_keep_counting_across_engine_restarts() {
        let mut before = Harness::new(1);
        before.play(demo(), 0.0, 0.0, T0);
        before.run_until(T0 + 1_000.0);
        let before_runs: Vec<u64> = before.events.lock().unwrap().iter().map(|e| e.run).collect();
        assert!(!before_runs.is_empty(), "the first sequencer emitted no transport events");
        let last_before = *before_runs.iter().max().unwrap();

        let mut after = Harness::new(2); // the sequencer of the restarted engine
        after.play(demo(), 0.0, 0.0, T0);
        after.run_until(T0 + 1_000.0);
        let after_runs: Vec<u64> = after.events.lock().unwrap().iter().map(|e| e.run).collect();
        assert!(!after_runs.is_empty(), "the restarted sequencer emitted no transport events");
        let first_after = *after_runs.iter().min().unwrap();

        assert!(first_after > last_before, "restarted engine reused run {first_after}, last run before was {last_before}");
    }

    #[test]
    fn stop_frees_exactly_the_run_groups_it_made() {
        let mut h = Harness::new(1);
        h.play(demo(), 0.0, 0.0, T0);
        h.run_until(T0 + 500.0);
        let made: Vec<i32> = h.sent_with("/g_new").iter().map(|m| match m.args[0] { OscType::Int(g) => g, _ => -1 }).collect();
        assert_eq!(made.len(), 4); // one per track
        h.stop();
        let mut freed: Vec<i32> = h.sent_with("/n_free").iter().map(|m| match m.args[0] { OscType::Int(g) => g, _ => -1 }).collect();
        freed.sort();
        assert_eq!(freed, made);
        // and every note went into one of those run groups
        assert!(h.notes().iter().all(|n| made.contains(&n.group)));
    }

    #[test]
    fn rrand_is_reproducible_with_the_same_seed_and_stays_in_range() {
        let mut snap = demo();
        snap.tracks[2].rrand.insert("cutoff".into(), [60.0, 100.0]);
        let cutoffs = |seed| {
            let mut h = Harness::new(seed);
            h.play(snap.clone(), 0.0, 0.0, T0);
            h.run_until(T0 + 2_000.0);
            h.notes().iter().filter(|n| n.synthdef == "sonic-pi-tb303").map(|n| n.p("cutoff")).collect::<Vec<_>>()
        };
        let (a, b, c) = (cutoffs(7), cutoffs(7), cutoffs(8));
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.iter().all(|v| (60.0..=100.0).contains(v)));
    }

    #[test]
    fn a_synth_or_param_change_while_playing_applies_from_the_next_note() {
        // The bass track (tb303) switches to piano with another cutoff one bar in — as the
        // Inspector does during playback. Notes already scheduled stay as they were.
        let snap = demo();
        let bass = snap.tracks.iter().position(|t| t.synthdef == "sonic-pi-tb303").expect("demo has a tb303 track");
        let bar_ms = snap.beats_per_bar * 60_000.0 / snap.bpm;
        let t0 = 1_000_000.0;
        let mut h = Harness::new(1);
        h.play(snap.clone(), 0.0, 0.0, t0);
        let changed_at = t0 + bar_ms;
        h.run_until(changed_at);
        let mut edited = snap.clone();
        edited.tracks[bass].synthdef = "sonic-pi-piano".into();
        edited.tracks[bass].params.insert("cutoff".into(), 42.0);
        h.update(edited);
        h.run_until(t0 + 4.0 * bar_ms);
        let notes = h.notes();
        let tb303: Vec<_> = notes.iter().filter(|n| n.synthdef == "sonic-pi-tb303").collect();
        let piano: Vec<_> = notes.iter().filter(|n| n.synthdef == "sonic-pi-piano").collect();
        assert!(!tb303.is_empty() && !piano.is_empty(), "tb303 {} / piano {} notes", tb303.len(), piano.len());
        assert!(tb303.iter().all(|n| n.at <= changed_at + LOOKAHEAD_MS + 20.0), "tb303 still played after the change");
        assert!(piano.iter().all(|n| n.at >= changed_at), "piano played before the change");
        assert!(piano.iter().all(|n| n.p("cutoff") == 42.0), "the new cutoff didn't reach the notes");
    }

    // ── Timed notes of code regions (M1.5) ──────────────────────────────────

    fn timed(offset: f64, synthdef: &str, note: f64) -> SnapTimed {
        SnapTimed { offset_bars: offset, synthdef: synthdef.into(), note, params: HashMap::from([("release".into(), 1.0), ("amp".into(), 1.0)]) }
    }

    /// The demo song with its regions replaced by one synth region of `length` bars holding `events`.
    fn timed_song(events: Vec<SnapTimed>, length: f64) -> Snapshot {
        let mut snap = demo();
        snap.cycle = None;
        snap.metronome = None;
        snap.length_bars = length;
        for t in snap.tracks.iter_mut() { t.regions.clear(); }
        let track = snap.tracks.iter_mut().find(|t| t.bufnum.is_none()).expect("the demo has a synth track");
        track.audible = true;
        track.regions.push(SnapRegion {
            start_bar: 0.0, length_bars: length, pattern_offset: 0.0, pattern_bars: 1.0, steps: 16,
            notes: vec![], hits: vec![], timed: events,
        });
        snap
    }

    /// (ms from T0, note) of every timed note that was sent, in time order.
    fn timed_notes(h: &Harness) -> Vec<(i64, i64)> {
        h.notes().iter().filter(|n| !n.is_click()).map(|n| ((n.at - T0).round() as i64, n.p("note") as i64)).collect()
    }

    #[test]
    fn timed_notes_play_at_their_bar_with_their_own_synthdef() {
        let snap = timed_song(vec![timed(0.0, "sonic-pi-prophet", 60.0), timed(0.5, "sonic-pi-beep", 64.0)], 1.0);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 2_000.0);
        let got: Vec<(i64, String, i64)> = h.notes().iter().filter(|n| !n.is_click())
            .map(|n| ((n.at - T0).round() as i64, n.synthdef.clone(), n.p("note") as i64)).collect();
        // 120 BPM: a bar is 2000 ms, so offset 0.5 is 1000 ms.
        assert_eq!(got, vec![(0, "sonic-pi-prophet".into(), 60), (1000, "sonic-pi-beep".into(), 64)]);
    }

    #[test]
    fn a_note_on_a_bar_boundary_plays_once() {
        let snap = timed_song(vec![timed(0.0, "sonic-pi-beep", 60.0), timed(1.0, "sonic-pi-beep", 61.0), timed(2.0, "sonic-pi-beep", 62.0)], 3.0);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 7_000.0);
        assert_eq!(timed_notes(&h), vec![(0, 60), (2_000, 61), (4_000, 62)]);
    }

    #[test]
    fn a_late_tick_neither_loses_nor_repeats_a_timed_note() {
        let song = || timed_song(vec![timed(0.0, "sonic-pi-beep", 60.0), timed(0.25, "sonic-pi-beep", 62.0), timed(1.0, "sonic-pi-beep", 64.0)], 4.0);
        let mut on_time = Harness::new(1);
        on_time.play(song(), 0.0, 0.0, T0);
        on_time.run_until(T0 + 6_000.0);

        let mut late = Harness::new(1);
        late.play(song(), 0.0, 0.0, T0);
        late.run_until(T0 + 100.0);
        // The thread stalls for 2.5 s: the one tick that follows must collect the windows it skipped.
        *late.now.lock().unwrap() = T0 + 2_500.0;
        late.st.tick();
        late.run_until(T0 + 6_000.0);

        assert_eq!(timed_notes(&late), timed_notes(&on_time));
        assert_eq!(timed_notes(&on_time), vec![(0, 60), (500, 62), (2_000, 64)]);
    }

    #[test]
    fn two_bounces_of_the_same_song_send_the_same_timed_notes() {
        let run = || {
            let mut h = Harness::new(7);
            h.play(timed_song(vec![timed(0.0, "sonic-pi-beep", 60.0), timed(0.75, "sonic-pi-beep", 67.0)], 2.0), 0.0, 0.0, T0);
            h.run_until(T0 + 4_000.0);
            timed_notes(&h)
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn timed_notes_parse_from_the_snapshot_json() {
        let r: SnapRegion = serde_json::from_str(r#"{"startBar":0,"lengthBars":1,"patternBars":1,"steps":16,"timed":[{"offsetBars":0.5,"synthdef":"sonic-pi-beep","note":60,"params":{"release":1}}]}"#).unwrap();
        assert_eq!(r.timed.len(), 1);
        assert_eq!(r.timed[0].offset_bars, 0.5);
        // Regions from before code regions have no `timed` key at all.
        let plain: SnapRegion = serde_json::from_str(r#"{"startBar":0,"lengthBars":1,"patternBars":1,"steps":16}"#).unwrap();
        assert!(plain.timed.is_empty());
    }

    #[test]
    fn a_note_on_the_edge_of_two_windows_fires_once() {
        // Real ticks rarely end a window exactly on a note's bar, so drive the collector with two
        // adjacent windows [0, 1) and [1, 2) that meet on the note at bar 1.
        let snap = timed_song(vec![timed(1.0, "sonic-pi-beep", 61.0)], 2.0);
        let mut h = Harness::new(1);
        h.play(snap.clone(), 0.0, 0.0, T0);
        let mut out = Vec::new();
        h.st.collect(&snap, 0.0, 1.0, T0, 2_000.0, &mut out);
        h.st.collect(&snap, 1.0, 2.0, T0 + 2_000.0, 2_000.0, &mut out);
        let played: Vec<(i64, i64)> = out.iter().map(|(at, m)| {
            let p = Played::from(*at, m);
            ((p.at - T0).round() as i64, p.p("note") as i64)
        }).collect();
        assert_eq!(played, vec![(2_000, 61)]);
    }

    #[test]
    fn a_sample_hit_sends_its_own_player_and_values() {
        // A hit that carries a complex player (start set, as the frontend chooses it) is sent to that player, with
        // its values; the track's own synthdef is only the fallback for a hit without one.
        let mut snap = demo();
        let region = snap.tracks.iter_mut().flat_map(|t| t.regions.iter_mut()).find(|r| !r.hits.is_empty()).unwrap();
        region.hits[0].synthdef = Some("sonic-pi-stereo_player".into());
        region.hits[0].params.insert("start".into(), 0.25);
        region.hits[0].params.insert("attack".into(), 1.0);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 8_000.0);
        let own: Vec<Played> = h.notes().into_iter().filter(|n| n.synthdef == "sonic-pi-stereo_player").collect();
        assert!(!own.is_empty(), "no hit used the complex player");
        assert!(own.iter().all(|n| (n.p("start") - 0.25).abs() < 1e-6), "start not sent: {own:?}");
        // attack is one beat, and the tempo of the demo is 120 bpm: 0.5 s.
        assert!(own.iter().all(|n| (n.p("attack") - 0.5).abs() < 1e-6), "attack not converted from beats at 120 bpm: {own:?}");
    }

    #[test]
    fn a_random_rate_is_multiplied_by_the_rate_factor_after_the_draw() {
        // Loop stretch with a random rate: the draw is the rate, and the stretch multiplies it (as Sonic Pi's
        // beat_stretch does after rrand). Here the draw is always 2.0 and the factor 0.5, so the sent rate is 1.0.
        let mut snap = demo();
        let region = snap.tracks.iter_mut().flat_map(|t| t.regions.iter_mut()).find(|r| !r.hits.is_empty()).unwrap();
        region.hits[0].synthdef = Some("sonic-pi-basic_stereo_player".into());
        region.hits[0].params.remove("rate");
        region.hits[0].rrand.insert("rate".into(), [2.0, 2.0]);
        region.hits[0].rate_factor = Some(0.5);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 8_000.0);
        let own: Vec<Played> = h.notes().into_iter().filter(|n| n.synthdef == "sonic-pi-basic_stereo_player" && n.p("buf") != 1.0).collect();
        assert!(!own.is_empty(), "no hit sent");
        // Only the hit with a random rate has a rate; every rate sent must be the draw times the factor (1.0 here).
        let rates: Vec<f64> = own.iter().map(|n| n.p("rate")).filter(|r| !r.is_nan()).collect();
        assert!(!rates.is_empty(), "the random-rate hit sent no rate: {own:?}");
        assert!(rates.iter().all(|r| (r - 1.0).abs() < 1e-9), "rate after the draw is not multiplied: {own:?}");
    }

    #[test]
    fn timed_notes_on_a_sample_track_are_not_sent_as_synths() {
        let mut snap = timed_song(vec![timed(0.0, "sonic-pi-beep", 60.0)], 1.0);
        let track = snap.tracks.iter_mut().find(|t| !t.regions.is_empty()).unwrap();
        track.bufnum = Some(1);   // a sample track: a code region must not make a synth on its bus
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + 2_000.0);
        assert!(h.notes().is_empty(), "a timed note reached a sample track: {:?}", h.notes());
    }

    /// A conversion case from the frontend fixture: the code region's snapshot and its converted notes' snapshot.
    #[derive(serde::Deserialize)]
    struct ConversionCase { name: String, placement: String, before: Snapshot, after: Snapshot }

    fn conversion_cases() -> Vec<ConversionCase> {
        serde_json::from_str(include_str!("../../tests/fixtures/conversion.cases.json")).unwrap()
    }

    /// Every note a snapshot sends, in a fixed order: by time (rounded to 1 µs), then synth, then pitch.
    fn sent_notes(snap: Snapshot) -> Vec<Played> {
        let bar_ms = 4.0 * 60_000.0 / snap.bpm;
        let bars = snap.tracks.iter().flat_map(|t| t.regions.iter()).map(|r| r.start_bar + r.length_bars).fold(0.0, f64::max);
        let mut h = Harness::new(1);
        h.play(snap, 0.0, 0.0, T0);
        h.run_until(T0 + bars * bar_ms + 1_000.0);
        let mut v: Vec<Played> = h.notes().into_iter().filter(|n| !n.is_click()).collect();
        v.sort_by(|a, b| {
            ((a.at * 1000.0).round() as i64).cmp(&((b.at * 1000.0).round() as i64))
                .then(a.synthdef.cmp(&b.synthdef))
                .then(a.p("note").total_cmp(&b.p("note")))
        });
        v
    }

    #[test]
    fn converted_notes_send_what_the_code_sends() {
        let cases = conversion_cases();
        assert!(!cases.is_empty());
        for c in cases {
            let before = sent_notes(c.before);
            let after = sent_notes(c.after);
            assert!(!before.is_empty(), "{}: the code plays nothing to compare", c.name);
            assert_eq!(before.len(), after.len(), "{}: number of notes", c.name);
            for (b, a) in before.iter().zip(&after) {
                // Times are the same bar arithmetic on both paths; 1e-6 ms is float noise, not a difference.
                assert!((b.at - a.at).abs() < 1e-6, "{}: time {} vs {}", c.name, b.at, a.at);
                assert_eq!(b.synthdef, a.synthdef, "{}: synth at {}", c.name, b.at);
                // out_bus is the track's bus. A new track has its own bus; any other conversion keeps the track's.
                let (mut bp, mut ap) = (b.params.clone(), a.params.clone());
                if c.placement == "newTracks" {
                    bp.remove("out_bus");
                    ap.remove("out_bus");
                }
                assert_eq!(bp, ap, "{}: args of the note at {}", c.name, b.at);
            }
        }
    }

    #[test]
    fn a_converted_notes_velocity_scales_the_amp_it_sends() {
        let case = conversion_cases().into_iter().find(|c| c.name == "one synth").unwrap();
        let mut halved = case.after.clone();
        for t in &mut halved.tracks {
            for r in &mut t.regions {
                for n in &mut r.notes {
                    n.velocity *= 0.5;
                }
            }
        }
        let full = sent_notes(case.after);
        let half = sent_notes(halved);
        assert_eq!(full.len(), half.len());
        for (f, h) in full.iter().zip(&half) {
            assert_eq!(h.p("amp"), f.p("amp") * 0.5, "the note at {}", f.at);
        }
    }
}
