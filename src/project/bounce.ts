// Bounce (File ▸ Export ▸ Song as Audio File) without React: what gets recorded, where it goes,
// the start-up flow, and how engine events turn into the overlay and the result message.

import type { Project } from "./types";
import type { BounceEvent } from "../engine/transport";

/** What a bounce records: the cycle range when the cycle is on, else bar 1 → end of the last region. */
export function bounceRange(p: Project): [number, number] | null {
  if (p.cycle.on && p.cycle.endBar > p.cycle.startBar) return [p.cycle.startBar, p.cycle.endBar];
  const end = Math.max(0, ...p.regions.map((r) => r.startBar + r.lengthBars));
  return end > 0 ? [0, end] : null;
}

/** The save dialog may return a name without the extension. */
export function wavPath(target: string): string {
  return target.toLowerCase().endsWith(".wav") ? target : `${target}.wav`;
}

const fileName = (path: string) => path.split("/").pop() ?? path;

export type ExportAudioDeps = {
  project: Project;
  /** Save dialog; null when cancelled. */
  pickPath: () => Promise<string | null>;
  /** Stop playback / recording before the bounce takes over the engine. */
  beforeBounce: () => void;
  start: (path: string, fromBar: number, toBar: number, project: Project) => Promise<void>;
  onStarted: (fileName: string) => void;
  onMessage: (text: string, error?: boolean) => void;
};

/** Range check → save dialog → stop transport → start the bounce → show the overlay. */
export async function exportAudio(d: ExportAudioDeps): Promise<void> {
  const range = bounceRange(d.project);
  if (!range) { d.onMessage("Nothing to bounce: the song has no regions"); return; }
  const target = await d.pickPath();
  if (!target) return;
  const path = wavPath(target);
  d.beforeBounce();
  try {
    await d.start(path, range[0], range[1], d.project);
    d.onStarted(fileName(path));
  } catch (err) {
    d.onMessage(`Bounce failed: ${String(err).replace(/^Error: /, "")}`, true);
  }
}

export type BounceOverlayState = { name: string; seconds: number; total: number } | null;
export type BounceToast = { text: string; error: boolean; ms?: number };

/** One engine event → the next overlay state and, when the bounce ended, the message to show. */
export function applyBounceEvent(overlay: BounceOverlayState, e: BounceEvent): { overlay: BounceOverlayState; toast?: BounceToast } {
  if (e.state === "progress") return { overlay: overlay ? { ...overlay, seconds: e.seconds, total: e.totalSeconds } : overlay };
  if (e.state === "cancelled") return { overlay: null, toast: { text: "Bounce cancelled", error: false } };
  if (e.state === "error") return { overlay: null, toast: { text: `Bounce failed: ${e.message}`, error: true } };
  const m = Math.floor(e.seconds / 60), s = String(Math.floor(e.seconds % 60)).padStart(2, "0");
  const warnings: string[] = [];
  if (e.late > 0) warnings.push(`${e.late} timing glitch${e.late === 1 ? "" : "es"} during the bounce: the file may contain clicks; try again with fewer apps running`);
  if (e.peak >= 1) warnings.push(`the mix clipped (peak ${(20 * Math.log10(e.peak)).toFixed(1)} dB): lower the master fader and bounce again`);
  const done = `Bounced ${fileName(e.path)} (${m}:${s})`;
  if (warnings.length) return { overlay: null, toast: { text: `${done}. Warning: ${warnings.join(". ")}.`, error: true, ms: 12000 } };
  return { overlay: null, toast: { text: done, error: false } };
}
