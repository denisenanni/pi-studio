// Restart the audio engine in place: check it may stop, stop playback, boot a fresh scsynth,
// rebuild the mixer on it. A refusal is decided before anything is stopped or cleared.
// Overlapping requests (a double click) share one restart.
import { invoke } from "@tauri-apps/api/core";
import type { Project } from "../project/types";
import { getEngineError, restartEngine } from "./client";
import { resetMixer, syncMixer } from "./mixer";
import { forgetLibraryPreview } from "./preview";
import { transportStop } from "./transport";

export type RestartResult = { ok: true } | { ok: false; error: string };

let inFlight: Promise<RestartResult> | null = null;

export type RestartOptions = {
  /** Puts the playback back at bar 1 (the same reset as loading a song). Runs only once the restart is allowed. */
  beforeRestart?: () => void;
};

/** A call made while a restart is running gets that restart's result; its own options are not used (every caller passes the same reset). */
export function restartAudioEngine(project: Project, opts: RestartOptions = {}): Promise<RestartResult> {
  if (!inFlight) inFlight = doRestart(project, opts).finally(() => { inFlight = null; });
  return inFlight;
}

async function doRestart(project: Project, opts: RestartOptions): Promise<RestartResult> {
  const refusal = await invoke<string | null>("engine_restart_refusal").catch(() => null);
  if (refusal) return { ok: false, error: refusal };
  opts.beforeRestart?.();
  transportStop(); // nothing plays into the old server
  resetMixer(); // its node ids mean nothing on the new one
  const outcome = await restartEngine();
  if (outcome.kind === "refused") {
    // The old engine never stopped: rebuild the mixer on it, the nodes were forgotten above.
    syncMixer(project);
    return { ok: false, error: outcome.message };
  }
  forgetLibraryPreview(); // its node lived on the server that was just replaced
  if (outcome.kind === "failed") return { ok: false, error: getEngineError() ?? "Audio engine restart failed" };
  syncMixer(project);
  return { ok: true };
}

/** The same restart, reporting each step through `say` (the toast / message line). */
export async function restartWithMessages(
  project: Project,
  say: (text: string, error?: boolean) => void,
  opts: RestartOptions = {},
): Promise<RestartResult> {
  say("Restarting the audio engine…");
  let r: RestartResult;
  try {
    r = await restartAudioEngine(project, opts);
  } catch (err) {
    r = { ok: false, error: `Audio engine restart failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (r.ok) say("Audio engine restarted");
  else say(r.error, true);
  return r;
}
