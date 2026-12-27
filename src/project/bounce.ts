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
  /** The song as it is now. Read when the bounce checks and starts, so edits made while it waited are in it. */
  currentProject: () => Project;
  /** Why no bounce can start now (one running, or a cancelled one still closing), or null. */
  busyReason: () => Promise<string | null>;
  /** Save dialog; null when cancelled. */
  pickPath: () => Promise<string | null>;
  /** Stop playback / recording before the bounce takes over the engine. */
  beforeBounce: () => void;
  /** What the code regions will not play in full (their pass errors, caps, a missing table). Waits for the table. */
  codeNotices: (project: Project) => Promise<string[]>;
  /** Ask whether to record anyway; false cancels before the save dialog. */
  confirmNotices: (notices: string[]) => Promise<boolean>;
  start: (path: string, fromBar: number, toBar: number, currentProject: () => Project) => Promise<void>;
  onStarted: (fileName: string) => void;
  /** The start call was rejected (nothing runs): close the overlay `onStarted` opened. */
  onStartFailed: () => void;
  onMessage: (text: string, error?: boolean) => void;
};

/** Range check → save dialog → stop transport → show the overlay → start the bounce. The engine
 *  returns at once and reports everything (even a failed file open) as events, so the overlay must
 *  exist before them; only a rejected start call (nothing running) closes it here. */
export async function exportAudio(d: ExportAudioDeps): Promise<void> {
  // One export flow at a time, dialog included: a menu item and its shortcut firing together must
  // not open two dialogs (the second start would then close the first bounce's overlay).
  if (exporting) {
    d.onMessage("A bounce is already being prepared: wait for it to start or cancel it first");
    return;
  }
  exporting = true;
  try {
    await exportAudioOnce(d);
  } finally {
    exporting = false;
  }
}

let exporting = false;

/** How long the engine may take to answer the busy check before the bounce gives up with a message. */
export const BUSY_WAIT_MS = 5_000;

/** `p`, or a failure with `message` if it has not settled within `ms`. */
function withDeadline<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

async function exportAudioOnce(d: ExportAudioDeps): Promise<void> {
  // The menu stays usable under the overlay; a second start would replace and then close the
  // running bounce's overlay (its Cancel with it).
  let busy: string | null;
  try {
    busy = await withDeadline(d.busyReason(), BUSY_WAIT_MS, "the engine did not answer in time");
  } catch (err) {
    d.onMessage(`Bounce failed: ${String(err).replace(/^Error: /, "")}`, true);
    return;
  }
  if (busy) { d.onMessage(busy); return; }
  const range = bounceRange(d.project);
  if (!range) { d.onMessage("Nothing to bounce: the song has no regions"); return; }
  let notices: string[];
  try {
    notices = await d.codeNotices(d.currentProject());
  } catch (err) {
    d.onMessage(`Bounce failed: ${String(err).replace(/^Error: /, "")}`, true);
    return;
  }
  try {
    if (notices.length && !(await d.confirmNotices(notices))) return cancelled(d);
    const target = await d.pickPath();
    if (!target) return cancelled(d);
    const path = wavPath(target);
    d.beforeBounce();
    d.onStarted(fileName(path));
    try {
      await d.start(path, range[0], range[1], d.currentProject);
    } catch (err) {
      d.onStartFailed();
      d.onMessage(`Bounce failed: ${String(err).replace(/^Error: /, "")}`, true);
    }
  } catch (err) {
    // The dialogs or the overlay failed: the bounce says so, rather than ending with nothing on screen.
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
  if (e.lostSeconds > 0) warnings.push(`${e.lostSeconds.toFixed(2)} s of audio went missing (the computer was too busy): bounce again with fewer apps running`);
  if (e.peak >= 1) warnings.push(`the mix clipped (peak ${(20 * Math.log10(e.peak)).toFixed(1)} dB): lower the master fader and bounce again`);
  const done = `Bounced ${fileName(e.path)} (${m}:${s})`;
  if (warnings.length) return { overlay: null, toast: { text: `${done}. Warning: ${warnings.join(". ")}.`, error: true, ms: 12000 } };
  return { overlay: null, toast: { text: done, error: false } };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The overlay's status line. */
export function bounceStatusText(seconds: number, total: number): string {
  if (total <= 0) return "Preparing…";
  if (seconds >= total) return "Letting effects ring out…";
  return `${clock(seconds)} / ${clock(total)}`;
}

/** Whether the bounce overlay is up — set synchronously by `started` / `failed` (an Export fired
 *  before React re-renders must already see it) and kept in step with the rendered overlay by `sync`. */
export function overlayGuard() {
  let active = false;
  return {
    started: () => { active = true; },
    failed: () => { active = false; },
    sync: (open: boolean) => { active = open; },
    active: () => active,
  };
}

/** The end of a bounce the user stopped before anything was written: said, so it is not silent. */
function cancelled(d: ExportAudioDeps): void {
  d.onMessage("Bounce cancelled: no file was written");
}
