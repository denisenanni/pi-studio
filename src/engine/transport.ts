// Frontend side of the Rust sequencer (src-tauri/src/engine/sequencer.rs).
// We describe *what* plays (a snapshot of tracks/regions with resolved scsynth groups, buses and
// buffers); Rust decides *when* and sends timetagged bundles from its own thread.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getSample, samplePlayerFor } from "./client";
import { isAudible, previewTarget, syncMixer, trackNodes } from "./mixer";
import type { Project, RrandRange } from "../project/types";
import { stretchEnabled, stretchRate } from "../project/stretch";

// ── Snapshot (mirrors the Rust `Snapshot` struct, camelCase) ────────────────

type Params = Record<string, number>;
type Rrand = Record<string, RrandRange>;

export type SnapNote = { step: number; note: number; duration: number; velocity: number; params: Params; rrand: Rrand };
export type SnapHit = { step: number; params: Params; rrand: Rrand };
export type SnapRegion = {
  startBar: number; lengthBars: number; patternOffset: number; patternBars: number; steps: number;
  notes: SnapNote[]; hits: SnapHit[]; hitParams: Params;
};
export type SnapTrack = {
  id: string; audible: boolean; group: number; bus: number; synthdef: string; bufnum: number | null;
  params: Params; rrand: Rrand; regions: SnapRegion[];
};
export type SnapMetronome = { group: number; bus: number; synthdef: string; bufnum: number };
export type Snapshot = {
  bpm: number; beatsPerBar: number; lengthBars: number; cycle: [number, number] | null; tracks: SnapTrack[];
  metronome: SnapMetronome | null;
};

export type SnapshotOptions = { metronome?: boolean };

const CLICK_SAMPLE = "elec_tick";

/** The click plays into the Main bus (via master balance/fader) — not a track, never exported. */
function metronomeSnap(on: boolean | undefined): SnapMetronome | null {
  if (!on) return null;
  const target = previewTarget();
  const s = getSample(CLICK_SAMPLE);
  if (!target || !s) return null;
  return { group: target.group, bus: target.bus, synthdef: samplePlayerFor(s), bufnum: s.bufnum };
}

/** Build the sequencer snapshot. Makes sure the mixer graph exists so every track has a group/bus. */
export function buildSnapshot(project: Project, opts: SnapshotOptions = {}): Snapshot {
  syncMixer(project);
  const anySolo = project.tracks.some((t) => t.solo);
  const tracks: SnapTrack[] = [];

  for (const t of project.tracks) {
    const nodes = trackNodes(t.id);
    if (!nodes) continue;
    const sample = t.kind === "sample" ? getSample(t.sample) : undefined;
    if (t.kind === "sample" && !sample) continue;

    const regions: SnapRegion[] = project.regions
      .filter((r) => r.trackId === t.id)
      .map((r) => {
        const p = r.pattern;
        return {
          startBar: r.startBar,
          lengthBars: r.lengthBars,
          patternOffset: r.patternOffset ?? 0,
          patternBars: p.bars,
          steps: p.steps,
          notes: t.kind === "synth"
            ? p.notes.map((n) => ({ step: n.step, note: n.note, duration: n.duration, velocity: n.velocity, params: n.params, rrand: n.rrandParams }))
            : [],
          hits: t.kind === "sample"
            ? p.activeSteps.flatMap((on, step) => (on ? [{ step, params: p.stepParams[step] ?? {}, rrand: p.stepRrandParams[step] ?? {} }] : []))
            : [],
          // Loop stretching: rate that fills the pattern length exactly (multiplies with a user `rate`).
          hitParams: (sample && stretchEnabled(t)
            ? { rate: stretchRate(sample.frames / sample.sample_rate, p, project) }
            : {}) as Params,
        };
      });

    tracks.push({
      id: t.id,
      audible: isAudible(t, anySolo),
      group: nodes.synthGroup,
      bus: nodes.bus,
      synthdef: sample ? samplePlayerFor(sample) : `sonic-pi-${t.synth}`,
      bufnum: sample ? sample.bufnum : null,
      params: t.params,
      rrand: t.rrandParams,
      regions,
    });
  }

  const { cycle } = project;
  return {
    bpm: project.bpm,
    beatsPerBar: project.timeSignature[0],
    lengthBars: project.lengthBars,
    cycle: cycle.on && cycle.endBar > cycle.startBar ? [cycle.startBar, cycle.endBar] : null,
    tracks,
    metronome: metronomeSnap(opts.metronome),
  };
}

// ── Commands ────────────────────────────────────────────────────────────────

const report = (err: unknown) => console.error("[transport]", err);

export function transportPlay(fromBar: number, project: Project, opts: SnapshotOptions = {}, countIn = 0) {
  invoke("transport_play", { fromBar, countIn, snapshot: buildSnapshot(project, opts) }).catch(report);
}

export function transportUpdate(project: Project, opts: SnapshotOptions = {}) {
  invoke("transport_update", { snapshot: buildSnapshot(project, opts) }).catch(report);
}

export function transportStop() {
  invoke("transport_stop").catch(report);
}

// ── Position events ─────────────────────────────────────────────────────────

/** "At `unixMs` the song is at `bar`" (sent at start, each cycle wrap, tempo change, and stop). */
export type TransportEvent = { playing: boolean; run: number; unixMs: number; bar: number; barMs: number };

export function onTransport(cb: (e: TransportEvent) => void): () => void {
  const un = listen<TransportEvent>("engine://transport", (e) => cb(e.payload));
  return () => { un.then((f) => f()); };
}

// ── Bounce (realtime render of the song to a WAV) ───────────────────────────

export type BounceEvent =
  | { state: "progress"; seconds: number; totalSeconds: number }
  | { state: "done"; path: string; seconds: number; late: number; peak: number; lostSeconds: number }
  | { state: "cancelled" }
  | { state: "error"; message: string };

/** Start recording bars `fromBar..toBar` (plus the effect tail) to `path`. The metronome is never included. */
export function bounceStart(path: string, fromBar: number, toBar: number, project: Project): Promise<void> {
  return invoke("bounce_start", { path, fromBar, toBar, snapshot: buildSnapshot(project, { metronome: false }) });
}

/** Why a bounce can't start right now (one running, or a cancelled one still closing its file), or null. */
export function bounceBusy(): Promise<string | null> {
  return invoke<string | null>("bounce_busy");
}

export function bounceCancel() {
  invoke("bounce_cancel").catch(report);
}

export function onBounce(cb: (e: BounceEvent) => void): () => void {
  const un = listen<BounceEvent>("engine://bounce", (e) => cb(e.payload));
  return () => { un.then((f) => f()); };
}
