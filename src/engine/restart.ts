// Restart the audio engine in place. The backend reserves the engine first: a refusal (a bounce
// running) stops nothing. Then playback stops, the mixer is forgotten, and the engine is replaced.
// Overlapping requests (a double click) share one restart.
import { invoke } from "@tauri-apps/api/core";
import type { Project } from "../project/types";
import { getEngineError, restartEngine } from "./client";
import { resetMixer, syncMixer } from "./mixer";
import { forgetLibraryPreview } from "./preview";
import { transportStop } from "./transport";

export type RestartResult = { ok: true } | { ok: false; error: string };

export type RestartOptions = {
  /** Puts the playback back at bar 1 (the same reset as loading a song). Runs only once the restart is reserved. */
  beforeRestart?: () => void;
};

let inFlight: Promise<RestartResult> | null = null;

/** The same restart, asked for again while it runs, gets the running one's result. */
export function restartAudioEngine(project: Project, opts: RestartOptions = {}): Promise<RestartResult> {
  if (!inFlight) inFlight = doRestart(project, opts).finally(() => { inFlight = null; });
  return inFlight;
}

function reasonOf(err: unknown): string {
  if (typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return String(err);
}

async function doRestart(project: Project, opts: RestartOptions): Promise<RestartResult> {
  try {
    await invoke("engine_restart_begin"); // refused: nothing has been touched yet
  } catch (err) {
    return { ok: false, error: reasonOf(err) };
  }
  let outcome;
  try {
    opts.beforeRestart?.();
    transportStop(); // nothing plays into the old server
    resetMixer(); // its node ids mean nothing on the new one
    outcome = await restartEngine();
  } catch (err) {
    // The engine was reserved but never replaced: let bounces start again.
    await invoke("engine_restart_cancel").catch(() => undefined);
    return { ok: false, error: `Audio engine restart failed: ${reasonOf(err)}` };
  }
  if (outcome.kind === "refused") {
    // The backend refused after all: the old engine is still running. Rebuild the mixer on it.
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
    r = { ok: false, error: `Audio engine restart failed: ${reasonOf(err)}` };
  }
  if (r.ok) say("Audio engine restarted");
  else say(r.error, true);
  return r;
}
