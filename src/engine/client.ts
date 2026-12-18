// Native engine client — talks to scsynth via the Rust backend (Tauri commands): boot, raw OSC
// send, loaded samples, incoming OSC. Arrangement playback timing lives in Rust (transport.ts).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// ── Types mirrored from src-tauri/src/engine ─────────────────────────────────

export type OscArg = string | number;
export type OscMsg = { address: string; args: OscArg[] };

export type EngineStatus = {
  ugens: number; synths: number; groups: number; synthdefs: number;
  avg_cpu: number; peak_cpu: number; sample_rate: number;
};
export type SampleInfo = { name: string; bufnum: number; channels: number; frames: number; sample_rate: number };
export type BootInfo = {
  paths: { scsynth: string; plugins: string; synthdefs: string; samples: string };
  status: EngineStatus;
  samples: SampleInfo[];
};

// ── Engine handle ────────────────────────────────────────────────────────────

export interface EngineInstance {
  /** Send one OSC message immediately (fire-and-forget). */
  send(address: string, ...args: OscArg[]): void;
  /** Send messages as one bundle; `atUnixMs` schedules them sample-accurately. */
  sendBundle(msgs: OscMsg[], atUnixMs?: number): void;
  readonly info: BootInfo;
}

let engine: EngineInstance | null = null;
let initPromise: Promise<void> | null = null;
let lastError: string | null = null;
const samplesByName = new Map<string, SampleInfo>();

function reportError(err: unknown) {
  console.error("[engine]", err);
}

function makeInstance(info: BootInfo): EngineInstance {
  return {
    info,
    send(address, ...args) {
      invoke("engine_send", { msgs: [{ address, args }] }).catch(reportError);
    },
    sendBundle(msgs, atUnixMs) {
      invoke("engine_send", { msgs, atUnixMs: atUnixMs ?? null }).catch(reportError);
    },
  };
}

/** Returns the engine if booted, otherwise null. */
export function getEngine(): EngineInstance | null {
  return engine;
}

/** Boots the engine if needed; resolves when ready (or failed — check getEngineError()). */
// Who wants to know when the engine goes booting → ready or error (the status light, the MIDI target).
const stateListeners = new Set<() => void>();

/** Calls `cb` whenever the engine changes state (booting, ready, error). Returns the unsubscribe. */
export function onEngineState(cb: () => void): () => void {
  stateListeners.add(cb);
  return () => stateListeners.delete(cb);
}

function announceState() {
  for (const cb of stateListeners) cb();
}

async function bootEngine(command: "engine_boot" | "engine_restart"): Promise<void> {
  try {
    const info = await invoke<BootInfo>(command);
    // A reloaded page may find the sequencer still running from before: stop it here, before
    // the engine counts as ready, so a Play pressed during boot always runs after this stop.
    await invoke("transport_stop").catch(reportError);
    samplesByName.clear();
    for (const s of info.samples) samplesByName.set(s.name, s);
    engine = makeInstance(info);
    lastError = null;
  } catch (err) {
    lastError = `Failed to start audio engine: ${String(err)}`;
    initPromise = null; // allow retry
  }
  announceState();
}

export async function initEngine(): Promise<void> {
  if (engine) return;
  if (!initPromise) initPromise = bootEngine("engine_boot");
  await initPromise;
}

/** Stops the running scsynth and boots a fresh one. Resolves true when the new engine is ready. */
export async function restartEngine(): Promise<boolean> {
  engine = null;
  announceState();
  initPromise = bootEngine("engine_restart");
  await initPromise;
  return engine !== null;
}

export function getEngineError(): string | null {
  return lastError;
}

/** Look up a loaded sample (bufnum, channel count) by Sonic Pi name, e.g. "bd_haus". */
export function getSample(name: string): SampleInfo | undefined {
  return samplesByName.get(name);
}

/** The Sonic Pi player synthdef to use for a sample. */
export function samplePlayerFor(s: SampleInfo): string {
  return s.channels === 1 ? "sonic-pi-basic_mono_player" : "sonic-pi-basic_stereo_player";
}

/** Subscribe to every OSC message coming back from scsynth. Returns an unsubscribe fn. */
export function onOsc(cb: (m: OscMsg) => void): () => void {
  const un = listen<OscMsg>("engine://osc", (e) => cb(e.payload));
  return () => { un.then((f) => f()); };
}

// ── Node IDs ────────────────────────────────────────────────────────────────

let _nodeId = 1000;
function nextNodeId(): number {
  const id = _nodeId;
  _nodeId = _nodeId >= 30000 ? 1000 : _nodeId + 1;
  return id;
}
export { nextNodeId as getNextNodeId };
