// The Start and Finish handles of a sample's window: where a dragged or stepped handle lands. Pure, no UI.
// Values are fractions of the file. A normal drag snaps to 0.1%; a fine drag (Option) moves at most
// FINE_MS_PER_PIXEL per pixel and snaps to FINE_GRID. Start stays at least windowGap() below Finish.

import { WINDOW_GAP } from "./sampleRate";

export type Handle = "start" | "finish";
export type Win = { start: number; finish: number };

/** A fine drag moves a handle at most this many milliseconds per pixel of pointer movement. */
export const FINE_MS_PER_PIXEL = 5;
/** The grid a fine drag snaps to: 1e-7 of the file (30 µs of a 5-minute sample). */
export const FINE_GRID = 1e-7;
/** The grid a normal drag snaps to. */
export const NORMAL_GRID = 0.001;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const digitsOf = (grid: number) => Math.round(-Math.log10(grid));
const onGrid = (x: number, grid: number) => Number((x * grid).toFixed(digitsOf(grid)));
// Each epsilon nudges a float that is meant to sit on the grid (0.26 stored as 0.26000000000000001) back onto it,
// so it does not round to the next step: floor and ceil each get the nudge that points at the grid point.
const snapTo = (v: number, grid: number) => onGrid(Math.round(v / grid), grid);
const floorOn = (v: number, grid: number) => onGrid(Math.floor(v / grid + 1e-6), grid);
const ceilOn = (v: number, grid: number) => onGrid(Math.ceil(v / grid - 1e-6), grid);

// The gap is checked on the gridded values: Start rounds down and Finish rounds up, so the gap holds for any stored value.
const startMax = (finish: number, gap: number, grid: number) => Math.max(0, floorOn(finish - gap, grid));
const finishMin = (start: number, gap: number, grid: number) => ceilOn(start + gap, grid);

/** The smallest gap between Start and Finish for a sample of `durationSec`: 1% of the file, or 20 ms of it when that is shorter. */
export function windowGap(durationSec: number): number {
  return Number.isFinite(durationSec) && durationSec > 0 ? Math.min(WINDOW_GAP, 0.02 / durationSec) : WINDOW_GAP;
}

/** The window with one handle moved to `value`: snapped to `grid`, kept in 0..1, and at least `gap` from the other handle. */
export function moveHandle(w: Win, which: Handle, value: number, gap = WINDOW_GAP, grid = NORMAL_GRID): Win {
  const v = clamp(value, 0, 1);
  if (which === "start") return { start: clamp(snapTo(v, grid), 0, startMax(w.finish, gap, grid)), finish: w.finish };
  return { start: w.start, finish: clamp(snapTo(v, grid), finishMin(w.start, gap, grid), 1) };
}

/** How far a fine drag moves per unit of pointer movement: 1 (the pointer's own movement) for a short sample or a
 *  wide waveform, less when a pixel would otherwise be more than FINE_MS_PER_PIXEL of the file. */
export function fineScale(widthPx: number, durationSec: number): number {
  if (!(widthPx > 0) || !(durationSec > 0)) return 1;
  return Math.min(1, (FINE_MS_PER_PIXEL / 1000) * widthPx / durationSec);
}

/** The window with one handle moved by a fine drag: `dFraction` is the pointer's movement across the waveform (a
 *  fraction of its width), `widthPx` the waveform's width. The movement is scaled by fineScale. */
export function fineMoveHandle(w: Win, which: Handle, dFraction: number, widthPx: number, durationSec: number): Win {
  // Without a length or a width the cap cannot be worked out: nothing moves, rather than at full pointer speed.
  if (!(widthPx > 0) || !(durationSec > 0)) return w;
  const current = which === "start" ? w.start : w.finish;
  return moveHandle(w, which, current + dFraction * fineScale(widthPx, durationSec), windowGap(durationSec), FINE_GRID);
}

/** The window with one handle moved by `direction` (1 or -1) times `amount` (a fraction, for example 0.01). */
export function stepHandle(w: Win, which: Handle, direction: 1 | -1, amount: number, gap = WINDOW_GAP): Win {
  return moveHandle(w, which, (which === "start" ? w.start : w.finish) + direction * amount, gap);
}

/** The lowest and highest value a handle can reach with the other handle where it is (Home and End). */
export function limitsOf(w: Win, which: Handle, gap = WINDOW_GAP): { min: number; max: number } {
  return which === "start"
    ? { min: 0, max: startMax(w.finish, gap, NORMAL_GRID) }
    : { min: finishMin(w.start, gap, NORMAL_GRID), max: 1 };
}

/** Where a pointer is across the waveform, as a fraction 0 to 1 (0 when the waveform has no width yet). */
export function fractionOf(clientX: number, rect: { left: number; width: number }): number {
  if (!(rect.width > 0)) return 0;
  return clamp((clientX - rect.left) / rect.width, 0, 1);
}
