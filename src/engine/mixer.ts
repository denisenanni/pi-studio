// Mixer graph on scsynth. Per track: a group holding [synths] → [fx] → strip (sonic-pi-fx_pan),
// all reading/writing the track's private stereo bus. Strips sum into the master bus, which the
// master node (sonic-pi-basic_mixer) sends to hardware out 0/1.
//
//   group TRACKS ─┬─ track group ─┬─ synth group   (notes/samples write → track bus)
//                 │               ├─ fx group      (later: fx chain on the track bus)
//                 │               └─ strip         (track bus → pan/amp → master bus)
//                 └─ …
//   group MASTER ─── master node   (master bus → out 0)

import { getEngine, type OscArg, type OscMsg } from "./client";
import { SYNTH_FX_LIST } from "../data/synthFx";
import type { Project, Track, TrackFx } from "../project/types";

const TRACKS_GROUP = 31000;
const MASTER_GROUP = 31001;
const MASTER_NODE = 31002;
const MASTER_METER = 31003;
const MASTER_PAN = 31004;
const SUM_BUS = 18;    // strips + previews sum here → master pan (balance)
const MASTER_BUS = 16; // after master pan → master node → out 0
const TRACK_BUS_BASE = 32;
const BUSES_PER_TRACK = 16; // room for the fx chain's intermediate buses
const MAX_TRACK_SLOTS = Math.floor((1024 - TRACK_BUS_BASE) / BUSES_PER_TRACK);

// scsynth add actions
const HEAD = 0, TAIL = 1, AFTER = 3;

export type TrackNodes = {
  slot: number;
  group: number;
  synthGroup: number;
  fxGroup: number;
  strip: number;
  meter: number;        // amp_stereo_monitor on the track bus (post-fx, pre-fader)
  bus: number;          // first channel of the track's stereo bus
  amp: number;
  pan: number;
  chainSig: string;                         // fx ids+keys in order — rebuild nodes when it changes
  fx: { id: string; node: number; sig: string }[];
};

export const MAX_FX_PER_TRACK = BUSES_PER_TRACK / 2 - 1;

/** Sonic Pi FX time params are in beats; scsynth wants seconds. */
const FX_BEAT_PARAMS = new Set(["phase", "decay", "max_phase"]);

function fxArgs(f: TrackFx, bpm: number): OscArg[] {
  const beatSec = 60 / bpm;
  const params: Record<string, number> = { ...f.params };
  if (f.fxKey === "echo") params.max_phase = Math.max(4, params.phase ?? 0.25); // delay line size, set at creation
  if (f.bypass) params.mix = 0;
  const args: OscArg[] = [];
  for (const [k, v] of Object.entries(params)) {
    args.push(k, FX_BEAT_PARAMS.has(k) || k.endsWith("_slide") ? v * beatSec : v);
  }
  return args;
}

const fxSynthName = (key: string) => SYNTH_FX_LIST.find((f) => f.key === key)?.supersonicName ?? `sonic-pi-fx_${key}`;

const nodes = new Map<string, TrackNodes>();
let nextStructId = 31100;
let ready = false;
let builtOn: unknown = null; // the engine instance the graph was built on
let masterAmp = 1;
let masterPan = 0;

function sendNow(msgs: OscMsg[]) {
  const e = getEngine();
  if (e && msgs.length) e.sendBundle(msgs);
}

export function dbToAmp(db: number): number {
  return db <= -60 ? 0 : Math.pow(10, db / 20);
}

/** Whether a track should be heard given mute/solo state. */
export function isAudible(t: Track, anySolo: boolean): boolean {
  return !t.mute && (!anySolo || t.solo);
}

/** Build master + container groups. Safe to call again after a webview reload (frees stale nodes). */
export function initMixer(): boolean {
  const engine = getEngine();
  if (ready && builtOn === engine) return true; // a new engine instance means a new server: build again
  if (!engine) return false;
  nodes.clear();
  masterAmp = 1;
  masterPan = 0;
  sendNow([
    { address: "/n_free", args: [TRACKS_GROUP] },
    { address: "/n_free", args: [MASTER_GROUP] },
    { address: "/g_new", args: [TRACKS_GROUP, HEAD, 0] },
    { address: "/g_new", args: [MASTER_GROUP, AFTER, TRACKS_GROUP] },
    { address: "/s_new", args: ["sonic-pi-fx_pan", MASTER_PAN, HEAD, MASTER_GROUP, "in_bus", SUM_BUS, "out_bus", MASTER_BUS, "pan", 0, "pan_slide", 0.03] },
    { address: "/s_new", args: ["sonic-pi-basic_mixer", MASTER_NODE, AFTER, MASTER_PAN, "in_bus", MASTER_BUS, "out_bus", 0, "amp", 1] },
    { address: "/s_new", args: ["sonic-pi-amp_stereo_monitor", MASTER_METER, AFTER, MASTER_NODE, "bus", 0] },
  ]);
  ready = true;
  builtOn = engine;
  return true;
}

/** Forget every node: the scsynth they lived on is gone. The next syncMixer rebuilds the whole graph. */
export function resetMixer(): void {
  nodes.clear();
  ready = false;
}

function freeSlot(): number {
  const used = new Set([...nodes.values()].map((n) => n.slot));
  for (let i = 0; i < MAX_TRACK_SLOTS; i++) if (!used.has(i)) return i;
  throw new Error("PiStudio: out of track buses");
}

/** Bring the scsynth graph in line with the project's tracks (create/free/update strips). */
export function syncMixer(project: Project): void {
  if (!initMixer()) return;
  const msgs: OscMsg[] = [];
  const anySolo = project.tracks.some((t) => t.solo);
  const live = new Set(project.tracks.map((t) => t.id));

  for (const [id, n] of nodes) {
    if (!live.has(id)) {
      msgs.push({ address: "/n_free", args: [n.group] });
      nodes.delete(id);
    }
  }

  for (const t of project.tracks) {
    const amp = isAudible(t, anySolo) ? dbToAmp(t.volumeDb) : 0;
    const pan = t.pan;
    let n = nodes.get(t.id);
    if (!n) {
      const slot = freeSlot();
      n = {
        slot,
        group: nextStructId++,
        synthGroup: nextStructId++,
        fxGroup: nextStructId++,
        strip: nextStructId++,
        meter: nextStructId++,
        bus: TRACK_BUS_BASE + slot * BUSES_PER_TRACK,
        amp, pan,
        chainSig: "",
        fx: [],
      };
      nodes.set(t.id, n);
      msgs.push(
        { address: "/g_new", args: [n.group, TAIL, TRACKS_GROUP] },
        { address: "/g_new", args: [n.synthGroup, HEAD, n.group] },
        { address: "/g_new", args: [n.fxGroup, AFTER, n.synthGroup] },
        { address: "/s_new", args: ["sonic-pi-fx_pan", n.strip, TAIL, n.group,
          "in_bus", n.bus, "out_bus", SUM_BUS, "amp", amp, "pan", pan, "amp_slide", 0.03, "pan_slide", 0.03] },
        { address: "/s_new", args: ["sonic-pi-amp_stereo_monitor", n.meter, AFTER, n.fxGroup, "bus", n.bus] },
      );
    } else if (n.amp !== amp || n.pan !== pan) {
      n.amp = amp;
      n.pan = pan;
      msgs.push({ address: "/n_set", args: [n.strip, "amp", amp, "pan", pan] });
    }
    syncFx(t, n, project.bpm, msgs);
  }
  const mAmp = dbToAmp(project.masterDb ?? 0);
  if (mAmp !== masterAmp) {
    masterAmp = mAmp;
    msgs.push({ address: "/n_set", args: [MASTER_NODE, "amp", mAmp, "amp_slide", 0.03] });
  }
  const mPan = project.masterPan ?? 0;
  if (mPan !== masterPan) {
    masterPan = mPan;
    msgs.push({ address: "/n_set", args: [MASTER_PAN, "pan", mPan] });
  }
  sendNow(msgs);
}

/**
 * Track fx chain: synths → bus0 → fx1 → bus1 → fx2 → … → busN → meter + strip.
 * Structure changes (add/remove/reorder) rebuild the fx nodes; param changes are live /n_set.
 */
function syncFx(t: Track, n: TrackNodes, bpm: number, msgs: OscMsg[]) {
  const chain = t.fxChain.slice(0, MAX_FX_PER_TRACK);
  const chainSig = chain.map((f) => `${f.id}:${f.fxKey}`).join("|");
  const sigOf = (f: TrackFx) => `${bpm}|${f.bypass ? 1 : 0}|${JSON.stringify(f.params)}`;

  if (chainSig !== n.chainSig) {
    msgs.push({ address: "/g_freeAll", args: [n.fxGroup] });
    n.fx = chain.map((f, i) => {
      const node = nextStructId++;
      msgs.push({ address: "/s_new", args: [fxSynthName(f.fxKey), node, TAIL, n.fxGroup,
        "in_bus", n.bus + i * 2, "out_bus", n.bus + (i + 1) * 2, ...fxArgs(f, bpm)] });
      return { id: f.id, node, sig: sigOf(f) };
    });
    const last = n.bus + chain.length * 2;
    msgs.push(
      { address: "/n_set", args: [n.strip, "in_bus", last] },
      { address: "/n_set", args: [n.meter, "bus", last] },
    );
    n.chainSig = chainSig;
    return;
  }
  chain.forEach((f, i) => {
    const live = n.fx[i];
    const sig = sigOf(f);
    if (live && live.sig !== sig) {
      live.sig = sig;
      msgs.push({ address: "/n_set", args: [live.node, ...fxArgs(f, bpm)] });
    }
  });
}

/** Meter node id → track id ("main" for the master). */
export function meterOwner(nodeId: number): string | null {
  if (nodeId === MASTER_METER) return "main";
  for (const [id, n] of nodes) if (n.meter === nodeId) return id;
  return null;
}

/** Current strip amp (linear) for a track — meters show pre-fader level × this. */
export function stripAmp(trackId: string): number {
  return nodes.get(trackId)?.amp ?? 0;
}

export function trackNodes(trackId: string): TrackNodes | undefined {
  return nodes.get(trackId);
}


/** Where library previews play: head of the tracks group, straight into the master bus. */
export function previewTarget(): { group: number; bus: number } | null {
  return initMixer() ? { group: TRACKS_GROUP, bus: SUM_BUS } : null;
}

// Long-lived engine objects (the running scheduler, scsynth node map) would keep old code after a
// hot update; reload the page instead so audio always runs the latest code.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
