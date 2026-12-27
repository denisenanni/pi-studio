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

// Who keeps state on the server (the user samples): told when the server is replaced, which is not the same
// as a state change: a refused restart changes the state and leaves the old server running.
const replacedListeners = new Set<() => void>();

export function onEngineReplaced(cb: () => void): () => void {
  replacedListeners.add(cb);
  return () => { replacedListeners.delete(cb); };
}

function announceReplaced() {
  for (const cb of replacedListeners) cb();
}

/** How a boot ended. "refused": a restart the backend would not do; the old engine is still running. */
type BootOutcome = { kind: "ready" } | { kind: "refused"; message: string } | { kind: "failed" };

async function bootEngine(command: "engine_boot" | "engine_restart"): Promise<BootOutcome> {
  try {
    const info = await invoke<BootInfo>(command);
    // A reloaded page may find the sequencer still running from before: stop it here, before
    // the engine counts as ready, so a Play pressed during boot always runs after this stop.
    await invoke("transport_stop").catch(reportError);
    samplesByName.clear();
    for (const s of info.samples) samplesByName.set(s.name, s);
    engine = makeInstance(info);
    lastError = null;
    announceReplaced();
    announceState();
    return { kind: "ready" };
  } catch (err) {
    if (isRefusal(err)) {
      announceState(); // the old engine is still there; the caller decides what to show
      return { kind: "refused", message: err.message };
    }
    lastError = `Failed to start audio engine: ${reasonOf(err)}`;
    initPromise = null; // allow retry
    announceReplaced(); // the old server was stopped before the failure
    announceState();
    return { kind: "failed" };
  }
}

/** The text of a backend error: a RestartError carries it in `message`, other errors are strings. */
function reasonOf(err: unknown): string {
  if (typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return String(err);
}

/** The backend refused a restart before stopping anything (see `RestartError` in lib.rs). */
function isRefusal(err: unknown): err is { kind: "refused"; message: string } {
  return typeof err === "object" && err !== null && (err as { kind?: unknown }).kind === "refused";
}

export async function initEngine(): Promise<void> {
  if (engine) return;
  if (!initPromise) initPromise = bootEngine("engine_boot").then(() => undefined);
  await initPromise;
}

/**
 * Stops the running scsynth and boots a fresh one. Resolves "ready" with the new engine, "refused"
 * when the backend would not stop the old one (the old engine is kept), or "failed".
 */
export async function restartEngine(): Promise<BootOutcome> {
  const previous = engine;
  engine = null; // nothing may be sent to the server being replaced
  lastError = null; // the old failure is not the status of the boot that is starting now
  announceState();
  const booting = bootEngine("engine_restart");
  initPromise = booting.then(() => undefined); // Play waits for this boot, as it does for the first one
  const outcome = await booting;
  if (outcome.kind === "refused") {
    engine = previous;
    announceState();
  }
  return outcome;
}

export function getEngineError(): string | null {
  return lastError;
}

/** Adds a sample loaded after boot (a user sample) to the registry, under its name. */
export function registerSample(s: SampleInfo): void {
  samplesByName.set(s.name, s);
}

export function unregisterSample(name: string): void {
  samplesByName.delete(name);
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
