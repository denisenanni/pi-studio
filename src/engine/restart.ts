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

export function restartAudioEngine(project: Project): Promise<RestartResult> {
  if (!inFlight) inFlight = doRestart(project).finally(() => { inFlight = null; });
  return inFlight;
}

async function doRestart(project: Project): Promise<RestartResult> {
  const refusal = await invoke<string | null>("engine_restart_refusal").catch(() => null);
  if (refusal) return { ok: false, error: refusal };
  transportStop(); // nothing plays into the old server
  resetMixer(); // its node ids mean nothing on the new one
  forgetLibraryPreview();
  if (!(await restartEngine())) return { ok: false, error: getEngineError() ?? "Audio engine restart failed" };
  syncMixer(project);
  return { ok: true };
}

/** The same restart, reporting each step through `say` (the toast / message line). */
export async function restartWithMessages(
  project: Project,
  say: (text: string, error?: boolean) => void,
): Promise<RestartResult> {
  say("Restarting the audio engine…");
  const r = await restartAudioEngine(project);
  if (r.ok) say("Audio engine restarted");
  else say(r.error, true);
  return r;
}
