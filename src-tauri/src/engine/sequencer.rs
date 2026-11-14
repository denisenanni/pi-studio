//! Arrangement sequencer: a dedicated thread that turns the project's regions into timetagged
//! OSC bundles a little ahead of time. Running here (not in the webview) keeps timing exact no
//! matter what the UI is doing or whether the window is in the background.
//!
//! The frontend sends a [`Snapshot`] (what to play: tracks, regions, patterns, resolved node/bus
//! ids) whenever the project changes; this thread decides *when*. Each playback run gets its own
//! group per track, so Stop frees exactly the notes of that run — including bundles still queued
//! inside scsynth (their `/s_new` targets a group that no longer exists).

use std::collections::HashMap;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rosc::{OscMessage, OscType};
use serde::{Deserialize, Serialize};

use super::osc::{msg, OscSender};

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
    /// Sample tracks: extra params for every hit in this region (e.g. a stretch `rate`).
    #[serde(default)]
    pub hit_params: HashMap<String, f64>,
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
    Play { from_bar: f64, count_in: f64, snapshot: Snapshot },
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
            .name("sonicx-sequencer".into())
            .spawn(move || {
                let mut st = State::new(out, Box::new(on_event));
                loop {
                    match rx.recv_timeout(TICK) {
                        Ok(Cmd::Play { from_bar, count_in, snapshot }) => st.play(from_bar, count_in, snapshot),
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
    /// metronome sounding (regions stay silent until `from_bar`).
    pub fn play(&self, from_bar: f64, count_in: f64, snapshot: Snapshot) {
        let _ = self.tx.send(Cmd::Play { from_bar, count_in, snapshot });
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
    out: OscSender,
    emit: Box<dyn Fn(TransportEvent) + Send>,
    snap: Option<Snapshot>,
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

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

impl State {
    fn new(out: OscSender, emit: Box<dyn Fn(TransportEvent) + Send>) -> Self {
        Self {
            out,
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
            rng: (now_ms() as u64) | 1,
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

    fn play(&mut self, from_bar: f64, count_in: f64, snapshot: Snapshot) {
        self.stop_silently();
        self.snap = Some(snapshot);
        self.run += 1;
        self.playing = true;
        self.silent_until = from_bar.max(0.0);
        self.cursor_bar = self.silent_until - count_in.max(0.0);
        self.cursor_ms = now_ms() + START_DELAY_MS;
        self.ensure_run_groups();
        self.emit_position(self.cursor_ms, self.cursor_bar);
        self.tick();
    }

    fn update(&mut self, snapshot: Snapshot) {
        let tempo_changed = self.snap.as_ref().map(|s| (Self::bar_ms(s) - Self::bar_ms(&snapshot)).abs() > 1e-6).unwrap_or(false);
        self.snap = Some(snapshot);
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
            (self.emit)(TransportEvent { playing: false, run: self.run, unix_ms: now_ms(), bar: self.cursor_bar, bar_ms: 0.0 });
        }
    }

    fn emit_position(&self, unix_ms: f64, bar: f64) {
        let bar_ms = self.snap.as_ref().map(Self::bar_ms).unwrap_or(2000.0);
        (self.emit)(TransportEvent { playing: true, run: self.run, unix_ms, bar, bar_ms });
    }

    fn tick(&mut self) {
        if !self.playing {
            return;
        }
        let Some(snap) = self.snap.clone() else { return };
        let bar_ms = Self::bar_ms(&snap);
        let horizon = now_ms() + LOOKAHEAD_MS;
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
                            let m = self.sample_msg(t, r, h, beat_sec, group);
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

    fn sample_msg(&mut self, t: &SnapTrack, r: &SnapRegion, h: &SnapHit, beat_sec: f64, group: i32) -> OscMessage {
        let mut params = self.resolve(&[&t.params, &r.hit_params, &h.params], &[&t.rrand, &h.rrand]);
        params.remove("buf");
        params.remove("out_bus");
        // A stretch rate multiplies with any user `rate`.
        if let (Some(stretch), Some(user)) = (r.hit_params.get("rate"), t.params.get("rate").or(h.params.get("rate"))) {
            params.insert("rate".into(), stretch * user);
        }
        let id = self.alloc_node();
        let mut args = vec![
            OscType::String(t.synthdef.clone()),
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
mod tests {
    use super::*;

    #[test]
    fn envelope_rules() {
        let mut p = HashMap::new();
        assert_eq!(note_envelope(&p, 1.0), (0.0, 0.0, 1.0));
        p.insert("release".into(), 0.2);
        assert_eq!(note_envelope(&p, 1.0), (0.0, 1.0, 0.2));
        p.insert("sustain".into(), 0.5);
        assert_eq!(note_envelope(&p, 1.0), (0.0, 0.5, 0.2));
    }
}
