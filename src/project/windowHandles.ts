// The Start and Finish handles of a sample's window: where a dragged or stepped handle lands. Pure, no UI.
// Values are fractions of the file, snapped to 0.1%; Start stays at least 1% below Finish.

import { WINDOW_GAP } from "./sampleRate";

export type Handle = "start" | "finish";
export type Win = { start: number; finish: number };

const snap = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// The gap is checked on the snapped values: Start rounds down and Finish rounds up, so the 1% gap holds for any
// stored value (the small epsilons keep a float such as 260.00000000000003 from rounding the wrong way).
const startMax = (finish: number) => Math.max(0, Math.floor((finish - WINDOW_GAP) * 1000 + 1e-9) / 1000);
const finishMin = (start: number) => Math.ceil((start + WINDOW_GAP) * 1000 - 1e-9) / 1000;

/** The window with one handle moved to `value`: snapped, kept in 0..1, and at least 1% from the other handle. */
export function moveHandle(w: Win, which: Handle, value: number): Win {
  const v = clamp(value, 0, 1);
  if (which === "start") return { start: clamp(snap(v), 0, startMax(w.finish)), finish: w.finish };
  return { start: w.start, finish: clamp(snap(v), finishMin(w.start), 1) };
}

/** The window with one handle moved by `direction` (1 or -1) times `amount` (a fraction, for example 0.01). */
export function stepHandle(w: Win, which: Handle, direction: 1 | -1, amount: number): Win {
  return moveHandle(w, which, (which === "start" ? w.start : w.finish) + direction * amount);
}

/** The lowest and highest value a handle can reach with the other handle where it is (Home and End). */
export function limitsOf(w: Win, which: Handle): { min: number; max: number } {
  return which === "start"
    ? { min: 0, max: startMax(w.finish) }
    : { min: finishMin(w.start), max: 1 };
}

/** Where a pointer is across the waveform, as a fraction 0 to 1 (0 when the waveform has no width yet). */
export function fractionOf(clientX: number, rect: { left: number; width: number }): number {
  if (!(rect.width > 0)) return 0;
  return clamp((clientX - rect.left) / rect.width, 0, 1);
}
