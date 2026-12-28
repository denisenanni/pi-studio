// Frontend side of the Rust sequencer (src-tauri/src/engine/sequencer.rs).
// We describe *what* plays (a snapshot of tracks/regions with resolved scsynth groups, buses and
// buffers); Rust decides *when* and sends timetagged bundles from its own thread.

import { groupNotices } from "../project/noticeList";
import { isSampleReady, startUserSample, sampleProblem, subscribeUserSamples, userSampleIds, waitForSamples } from "./userSamples";
import { isUserSample } from "../project/types";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getSample, samplePlayerFor } from "./client";
import { isAudible, previewTarget, syncMixer, trackNodes } from "./mixer";
import type { Project, Region, RrandRange, Track } from "../project/types";
import { sampleSend } from "../project/sampleControls";
import { expandRegion } from "../code/expand";
import { randomTable } from "../code/randomTable";
import { setPlaybackNotice } from "./notice";

/** How long a bounce waits for the random table before it fails. */
export const TABLE_WAIT_MS = 10_000;

/** Notes and evaluation steps for the whole song, shared by its audible code regions in track order, then region order. */
import { MAX_SONG_EVENTS, MAX_SONG_STEPS } from "../code/expand";
export { MAX_SONG_EVENTS, MAX_SONG_STEPS };

// ── Snapshot (mirrors the Rust `Snapshot` struct, camelCase) ────────────────

type Params = Record<string, number>;
type Rrand = Record<string, RrandRange>;

export type SnapNote = { step: number; note: number; duration: number; velocity: number; params: Params; rrand: Rrand };
/** A sample hit. `synthdef` is the player Sonic Pi would choose for its call; params are the values sent. */
export type SnapHit = { step: number; params: Params; rrand: Rrand; synthdef?: string; rateFactor?: number };
/** A note of a code region, at `offsetBars` from the region's start. */
export type SnapTimed = { offsetBars: number; synthdef: string; note: number; params: Params };
export type SnapRegion = {
  startBar: number; lengthBars: number; patternOffset: number; patternBars: number; steps: number;
  notes: SnapNote[]; hits: SnapHit[];
  /** Code regions only: the notes their code makes (absent for other regions). */
  timed?: SnapTimed[];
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

/** What the song's code regions may still use, and the messages about what they could not play. */
type CodeBudget = { events: number; steps: number; notices: string[] };

/** The notes a code region makes, from pass 0 with its seed. Silent for passes that wait on the table. */
function codeTimed(r: Region, t: Track, project: Project, budget: CodeBudget): SnapTimed[] {
  const bpb = project.timeSignature[0];
  const code = r.code;
  if (!code) return [];
  const exp = expandRegion({
    valid: code.valid, seed: code.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
    offsetBeats: (code.offsetBars ?? 0) * bpb, synth: t.synth, table: randomTable.table(),
    eventBudget: budget.events, stepBudget: budget.steps,
  });
  budget.events = Math.max(0, budget.events - exp.events.length);
  budget.steps = Math.max(0, budget.steps - exp.steps);
  // Silent for want of the table: the region is named, and only a song that draws random numbers gets this.
  const table = randomTable.current;
  if (exp.status === "loading" && table.status === "error") budget.notices.push(`${r.name}: ${table.message}`);
  if (exp.error) budget.notices.push(`${r.name}: ${exp.error}`);
  for (const p of exp.passErrors) budget.notices.push(`${r.name}, pass ${p.pass + 1}: ${p.message}`);
  return exp.events.map((e) => ({ offsetBars: e.beat / bpb, synthdef: `sonic-pi-${e.synth}`, note: e.note, params: e.params }));
}

export function hasCodeRegion(project: Project): boolean {
  return project.regions.some((r) => r.code !== undefined);
}

/** Build the sequencer snapshot. Makes sure the mixer graph exists so every track has a group/bus. */
export function buildSnapshot(project: Project, opts: SnapshotOptions = {}): Snapshot {
  return buildSnapshotWithNotices(project, opts).snapshot;
}

/** The snapshot, and the messages for what its code regions could not play (empty when all is well). */
export function buildSnapshotWithNotices(project: Project, opts: SnapshotOptions = {}): { snapshot: Snapshot; notices: string[] } {
  syncMixer(project);
  const budget: CodeBudget = { events: MAX_SONG_EVENTS, steps: MAX_SONG_STEPS, notices: [] };
  const anySolo = project.tracks.some((t) => t.solo);
  const tracks: SnapTrack[] = [];
  const silent: string[] = [];

  for (const t of project.tracks) {
    const nodes = trackNodes(t.id);
    if (!nodes) continue;
    const sample = t.kind === "sample" ? getSample(t.sample) : undefined;
    if (t.kind === "sample" && !sample) {
      // Silent, and the notice says why: an unknown name, or a user sample that is not loaded.
      const why = isUserSample(t.sample) ? (sampleProblem(t.sample) ?? "not loaded") : "unknown sample";
      silent.push(`${t.name} is silent: ${why}`);
      continue;
    }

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
          // Sample tracks: each hit carries the player and the values sendValues gives (the same ones the export
          // writes, normalised as Sonic Pi does). Random ranges stay with the engine, as before.
          hits: t.kind === "sample" && sample
            ? p.activeSteps.flatMap((on, step) => {
              if (!on) return [];
              const randomKeys = [...Object.keys(t.rrandParams), ...Object.keys(p.stepRrandParams[step] ?? {})];
              const send = sampleSend(t, p, p.stepParams[step] ?? {}, project, sample, randomKeys);
              return [{ step, params: send.params as Params, rrand: p.stepRrandParams[step] ?? {}, synthdef: send.synthdef,
                ...(send.rateFactor !== undefined ? { rateFactor: send.rateFactor } : {}) }];
            })
            : [],
          // A muted or silenced track makes no sound, so its code region spends none of the song's budget.
          ...(r.code && t.kind === "synth" && isAudible(t, anySolo) ? { timed: codeTimed(r, t, project, budget) } : {}),
        };
      });

    tracks.push({
      id: t.id,
      audible: isAudible(t, anySolo),
      group: nodes.synthGroup,
      bus: nodes.bus,
      synthdef: sample ? samplePlayerFor(sample) : `sonic-pi-${t.synth}`,
      bufnum: sample ? sample.bufnum : null,
      // Sample tracks send their values per hit (above), so the track sends none of its own.
      params: t.kind === "sample" ? {} : t.params,
      rrand: t.rrandParams,
      regions,
    });
  }

  const { cycle } = project;
  const snapshot: Snapshot = {
    bpm: project.bpm,
    beatsPerBar: project.timeSignature[0],
    lengthBars: project.lengthBars,
    cycle: cycle.on && cycle.endBar > cycle.startBar ? [cycle.startBar, cycle.endBar] : null,
    tracks,
    metronome: metronomeSnap(opts.metronome),
  };
  return { snapshot, notices: groupNotices([...silent, ...budget.notices]) };
}

// ── Commands ────────────────────────────────────────────────────────────────

const report = (err: unknown) => console.error("[transport]", err);

/** The song and options last sent while playing: re-sent once the random table arrives. */
let live: { project: Project; opts: SnapshotOptions } | null = null;

/** `p`, or a failure with `message` if it has not settled within `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Build the snapshot for playback and show its notices (one line; null when there are none). */
function sendSnapshot(project: Project, opts: SnapshotOptions): Snapshot {
  const { snapshot, notices } = buildSnapshotWithNotices(project, opts);
  setPlaybackNotice(notices.length ? notices.join("; ") : null);
  return snapshot;
}

/** The token of a Play waiting for the song's user samples to load; Stop clears it, so that Play never starts. */
let pendingPlay: object | null = null;

export function transportPlay(fromBar: number, project: Project, opts: SnapshotOptions = {}, countIn = 0) {
  live = { project, opts };
  if (hasCodeRegion(project)) void randomTable.load();
  const start = () => {
    pendingPlay = null;
    // The song as it is now: edits made while the samples loaded are in it.
    const now = live ?? { project, opts };
    invoke("transport_play", { fromBar, countIn, snapshot: sendSnapshot(now.project, now.opts) }).catch(report);
  };
  const ids = userSampleIds(project);
  if (ids.every(isSampleReady)) {
    pendingPlay = null;
    start();
    return;
  }
  // Play waits (up to LOAD_WAIT_MS) for the samples; a track whose sample is still missing is silent, and says so.
  const token = {};
  pendingPlay = token;
  void waitForSamples(ids).then(() => {
    if (pendingPlay === token) start();
  });
}

export function transportUpdate(project: Project, opts: SnapshotOptions = {}) {
  live = { project, opts };
  // A sample the song has just started to use loads now; its track sounds when it is ready (see below).
  for (const id of userSampleIds(project)) startUserSample(id);
  invoke("transport_update", { snapshot: sendSnapshot(project, opts) }).catch(report);
}

export function transportStop() {
  live = null;
  pendingPlay = null;
  setPlaybackNotice(null);
  invoke("transport_stop").catch(report);
}

// While playing, the song is sent again once the random table settles (loaded, or failed, which sets the
// notice that says why). Until then, code that draws random numbers is silent.
// Not while a Play waits for its samples: that Play starts with the song as it is then.
randomTable.subscribe((s) => {
  if ((s.status === "ready" || s.status === "error") && live && !pendingPlay) transportUpdate(live.project, live.opts);
});

// A user sample that becomes ready (or fails) while the song plays: the snapshot is sent again, so its track
// sounds, or its notice says why not. Nothing is sent while a Play is still waiting for its samples.
subscribeUserSamples((_id, status) => {
  if (status === "ready" && live && !pendingPlay) transportUpdate(live.project, live.opts);
});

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

/** What the song's code regions will not play in full, after the random table has loaded (a bounce
 *  waits for it the same way). Empty when the song has no code regions. */
export async function bounceNotices(project: Project): Promise<string[]> {
  const ids = userSampleIds(project);
  await waitForSamples(ids);
  if (!hasCodeRegion(project)) return ids.length ? buildSnapshotWithNotices(project, { metronome: false }).notices : [];
  await withTimeout(randomTable.load(), TABLE_WAIT_MS, "the random table did not load in time");
  // A missing table is not a refusal: the bounce warns about the regions (in the notices) and records them silent.
  if (randomTable.current.status === "idle" || randomTable.current.status === "loading") throw new Error("the random table is still loading");
  return buildSnapshotWithNotices(project, { metronome: false }).notices;
}

/** The song as it is once its user samples have settled. A sample added while waiting is waited for too. */
async function settledProject(currentProject: () => Project): Promise<Project> {
  for (;;) {
    const ids = userSampleIds(currentProject());
    await waitForSamples(ids);
    const now = currentProject();
    if (userSampleIds(now).every((id) => ids.includes(id))) return now;
  }
}

/** Start recording bars `fromBar..toBar` (plus the effect tail) to `path`. The metronome is never included.
 *  The song is read after its samples settle (`currentProject`), so edits made while waiting are recorded.
 *  A song with code regions waits for the random table; if it cannot load, the bounce fails with its message. */
export async function bounceStart(path: string, fromBar: number, toBar: number, currentProject: () => Project): Promise<void> {
  const project = await settledProject(currentProject);
  if (hasCodeRegion(project)) {
    await withTimeout(randomTable.load(), TABLE_WAIT_MS, "the random table did not load in time");
    const s = randomTable.current;
    if (s.status === "idle" || s.status === "loading") throw new Error("the random table is still loading");
  }
  const { snapshot, notices } = buildSnapshotWithNotices(project, { metronome: false });
  setPlaybackNotice(notices.length ? notices.join("; ") : null);
  return invoke("bounce_start", { path, fromBar, toBar, snapshot });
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
