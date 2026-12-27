// The user samples a song plays: loaded into the engine on demand (only the ones the song uses, or
// that are asked for), registered like the bundled samples while loaded, and freed when the song closes.
// An engine restart forgets them all; a load that was in flight then never registers into the new engine.
import { invoke } from "@tauri-apps/api/core";
import { onEngineReplaced, registerSample, unregisterSample, type SampleInfo } from "./client";
import { isUserSample, type Project } from "../project/types";

/** How long Play or Bounce waits for the samples the song uses before it goes ahead without them. */
export const LOAD_WAIT_MS = 15_000;

// A loading entry has a token: a load that answers after its sample was forgotten (or reloaded) finds another one.
type Entry = { status: "loading"; done: Promise<void>; token: object } | { status: "ready" } | { status: "failed"; message: string };

const entries = new Map<string, Entry>();
/** Bumped whenever the registry is emptied. A load that finishes under an older number changes nothing. */
let generation = 0;
const listeners = new Set<(id: string, status: "ready" | "failed") => void>();

/** Calls `cb` with the id and the outcome whenever a sample becomes ready or fails. Returns the unsubscribe. */
export function subscribeUserSamples(cb: (id: string, status: "ready" | "failed") => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** The distinct user sample ids the song's sample tracks play. */
export function userSampleIds(project: Project): string[] {
  return [...new Set(project.tracks.filter((t) => t.kind === "sample" && isUserSample(t.sample)).map((t) => t.sample))];
}

export function isSampleReady(id: string): boolean {
  return entries.get(id)?.status === "ready";
}

/** Why a user sample is not playing, or null when it is ready. */
/** Why a sample failed to load (its message), or null when it did not fail. Loading or not yet loaded is not a failure. */
export function sampleFailure(id: string): string | null {
  const e = entries.get(id);
  return e?.status === "failed" ? e.message : null;
}

export function sampleProblem(id: string): string | null {
  const e = entries.get(id);
  if (e?.status === "ready") return null;
  if (e?.status === "failed") return e.message;
  if (e?.status === "loading") return "still loading";
  return "not loaded";
}

/** True while any user sample is loaded or loading. */
export function hasUserSamples(): boolean {
  return entries.size > 0;
}

/** Where the library keeps an imported sample's file (the waveform reads it from there). Rejects when it is gone. */
export function samplePath(id: string): Promise<string> {
  return invoke<string>("sample_path", { id });
}

/** Loads one sample. Concurrent calls share one load; a failed one is tried again. Never rejects. */
export function loadUserSample(id: string): Promise<void> {
  const e = entries.get(id);
  if (e?.status === "ready") return Promise.resolve();
  if (e?.status === "loading") return e.done;
  const gen = generation;
  const token = {};
  const current = () => {
    const x = entries.get(id);
    return gen === generation && x?.status === "loading" && x.token === token;
  };
  const done = invoke<Omit<SampleInfo, "name">>("sample_load", { id }).then(
    (info) => {
      if (!current()) return;
      registerSample({ ...info, name: id });
      entries.set(id, { status: "ready" });
      for (const cb of listeners) cb(id, "ready");
    },
    (err: unknown) => {
      if (!current()) return;
      entries.set(id, { status: "failed", message: String(err).replace(/^Error: /, "") });
      for (const cb of listeners) cb(id, "failed");
    },
  );
  entries.set(id, { status: "loading", done, token });
  return done;
}

/** Drops one sample from the registry: the song's name for it goes, and a load still running cannot register it.
 *  Its engine buffer is not touched here (the delete that calls this frees it). */
export function forgetUserSample(id: string): void {
  if (!entries.has(id)) return;
  entries.delete(id);
  unregisterSample(id);
}

/** Starts loading a sample the song has just begun to use, unless it has been tried before. A sample that
 *  failed is not retried here: that would repeat on every edit. Play and Bounce retry it. */
export function startUserSample(id: string): void {
  if (!entries.has(id)) void loadUserSample(id);
}

/** Waits up to `ms` for each sample. Returns the reason for each one that is still not ready. */
export async function waitForSamples(ids: string[], ms: number = LOAD_WAIT_MS): Promise<Map<string, string>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  await Promise.race([Promise.all(ids.map(loadUserSample)), limit]);
  clearTimeout(timer);
  return new Map(ids.filter((id) => !isSampleReady(id)).map((id) => [id, sampleProblem(id) ?? "not loaded"]));
}

/** Frees every user sample in the engine and forgets them here. The caller stops playback first. */
export async function freeUserSamples(): Promise<void> {
  if (entries.size === 0) return;
  generation++;
  for (const id of entries.keys()) unregisterSample(id);
  entries.clear();
  await invoke("sample_free_all").catch(() => undefined);
}

// A new engine (boot, restart, or a failed restart) has none of these buffers. A refused restart keeps the old one.
onEngineReplaced(() => {
  if (entries.size === 0) return;
  generation++;
  for (const id of entries.keys()) unregisterSample(id);
  entries.clear();
});
