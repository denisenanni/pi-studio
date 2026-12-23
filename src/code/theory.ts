// Sonic Pi 4.6.0's theory functions for code regions. Paths cited here are under
// app/server/ruby/lib/sonicpi/. The note, scale and chord tables are Sonic Pi's (MIT, see NOTICE).

import { CHORD, SCALE } from "./theoryTables";

/** A number and whether Ruby holds it as an Integer (integer division floors; floats do not). */
export type Num = { v: number; int: boolean };

/** A theory function's refusal, where Sonic Pi raises. */
export class TheoryError extends Error {}

/** Most octaves and inversion steps: enough for any music, and no frozen app. */
const MAX_OCTAVES = 100;
const MAX_SHIFT = 1000;

/** note.rb NOTES_TO_INTERVALS, keys lower-cased (lookup downcases the name). */
const INTERVALS: Record<string, number> = {
  cf: -1, cb: -1, c: 0, cs: 1, df: 1, db: 1, d: 2, eb: 3, ef: 3, ds: 3, e: 4, fb: 4, ff: 4,
  f: 5, es: 5, fs: 6, gb: 6, gf: 6, g: 7, gs: 8, ab: 8, af: 8, a: 9, bb: 10, bf: 10, as: 10, b: 11, bs: 12,
};

/** A note name (`c`, `Eb3`, `fs-1`) to MIDI, or null when it is not one: note.rb MIDI_NOTE_RE and
 *  Note#initialize. The octave defaults to 4, so `c` is 60. */
export function noteFromName(name: string): number | null {
  const m = /^([a-gA-G][sSbBfF]?)(-?[0-9]*)$/.exec(name);
  if (!m) return null;
  const interval = INTERVALS[m[1].toLowerCase()];
  if (interval === undefined) return null;
  const octave = m[2] === "" ? 4 : Number(m[2]) || 0;   // Ruby: "-".to_i is 0
  return octave * 12 + interval + 12;
}

/** The message for a `#` note name, with the `s` spelling to write instead. */
/** `name` is the letter, with an accidental if it has one (`c`, `cs`, `eb`); the # is a comment to Ruby. */
export function sharpMessage(name: string, octave: string): string {
  const written = name.length === 2 ? name : `${name}s`;
  return `Sonic Pi writes sharps with s, not #: write :${written}${octave}`;
}

function intervals(table: Record<string, number[]>, name: string, what: string): number[] {
  if (!Object.prototype.hasOwnProperty.call(table, name)) throw new TheoryError(`unknown ${what} name :${name}`);
  return table[name];
}

/** Octaves for a scale: Array * n in scale.rb, so a negative count is an error in Sonic Pi. */
function octaves(n: number): number {
  const whole = Math.trunc(n);
  if (!(whole >= 0 && whole <= MAX_OCTAVES)) throw new TheoryError(`num_octaves must be from 0 to ${MAX_OCTAVES}`);
  return whole;
}

/** scale.rb Scale#initialize: the tonic, then each interval added in turn (the top note is included). */
export function scaleNotes(tonic: Num, name: string, numOctaves = 1): Num[] {
  const steps = intervals(SCALE, name, "scale");
  let { v, int } = tonic;
  const out: Num[] = [{ v, int }];
  for (let o = 0; o < octaves(numOctaves); o++) {
    for (const step of steps) {
      v += step;
      int = int && Number.isInteger(step);
      out.push({ v, int });
    }
  }
  return out;
}

/** chord.rb Chord#initialize. */
export function chordNotes(tonic: Num, name: string, numOctaves = 1): Num[] {
  const steps = intervals(CHORD, name, "chord");
  if (!Number.isInteger(numOctaves)) throw new TheoryError("num_octaves must be a whole number");
  if (numOctaves < 0) return [];   // Integer#times with a negative count runs no times
  const out: Num[] = [];
  for (let o = 0; o < octaves(numOctaves); o++) {
    for (const i of steps) out.push({ v: tonic.v + i + o * 12, int: tonic.int });
  }
  return out;
}

const ascending = (a: Num, b: Num) => a.v - b.v;

/** western_theory.rb chord_invert: up moves the lowest (first) note an octave up; down moves the last
 *  one an octave down and sorts; the result is sorted. The shift rounds half away from zero (Ruby). */
export function invert(notes: Num[], shift: number, charge: (work: number) => void = () => {}): Num[] {
  let steps = Math.sign(shift) * Math.round(Math.abs(shift));
  if (!(Math.abs(steps) <= MAX_SHIFT)) throw new TheoryError(`inversion shift must be within ${MAX_SHIFT}`);
  let out = [...notes];
  if (steps !== 0 && !out.length) throw new TheoryError("cannot invert an empty list");
  for (; steps > 0; steps--) {
    charge(out.length);   // each step copies the list: counted against the pass's step budget
    out = [...out.slice(1), { v: out[0].v + 12, int: out[0].int }];
  }
  for (; steps < 0; steps++) {
    charge(out.length);
    const last = out[out.length - 1];
    out = [...out.slice(0, -1), { v: last.v - 12, int: last.int }].sort(ascending);
  }
  return out.sort(ascending);
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

/** scale.rb from_roman. */
function fromRoman(s: string): number | null {
  if (!/^M{0,4}(CM|CD|D?C{0,4})(XC|XL|L?X{0,4})(IX|IV|V?I{0,4})$/i.test(s)) return null;
  const v = [...s.toUpperCase()].map((c) => ROMAN[c]);
  let out = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i + 1] > v[i]) { out += v[i + 1] - v[i]; i++; } else out += v[i];
  }
  return out;
}

/** scale.rb resolve_degree_index: a number or a roman numeral from 1, as an index from 0. */
function degreeIndex(degree: number | string): number {
  const n = typeof degree === "number" ? degree
    : /^[+-]?(0|[1-9][0-9]*)$/.test(degree) ? Number(degree) : fromRoman(degree);
  if (n === null || !Number.isFinite(n) || !(n > 0)) throw new TheoryError(`invalid scale degree ${degree}: a number or roman numeral above 0`);
  return n - 1;
}

/** scale.rb resolve_degree: the note of a scale degree; a, aa, d, dd and p prefixes shift it. */
export function degreeNote(degree: number | string, tonic: Num, scale: string): Num {
  const notes = scaleNotes(tonic, scale, 1);
  let augmentation = 0;
  if (typeof degree === "string") {
    degree = degree.toLowerCase();
    const prefix = /^(p|aa|a|dd|d)/.exec(degree)?.[1];
    if (prefix) {
      augmentation = { p: 0, aa: 2, a: 1, dd: -2, d: -1 }[prefix]!;
      degree = degree.slice(prefix.length);
    }
  }
  const index = degreeIndex(degree);
  const length = notes.length - 1;
  const octave = Math.floor(index / length);
  const note = notes[Math.trunc(index - octave * length)];
  return { v: note.v + octave * 12 + augmentation, int: note.int };
}

/** chord.rb resolve_degree: every other note from the degree, out of two octaves of the scale. */
export function degreeChord(degree: number | string, tonic: Num, scale: string, count: number): Num[] {
  if (!(Math.trunc(count) >= 0)) throw new TheoryError("the number of notes in a chord must be 0 or more");
  const from = Math.trunc(degreeIndex(degree));
  return scaleNotes(tonic, scale, 2).slice(from).filter((_, i) => i % 2 === 0).slice(0, Math.trunc(count));
}

/** lang/core.rb redistribute: pairs the front of v1 with the front of v2 until one runs out. Each pair is
 *  unshifted, so the new list is in reverse order, as Sonic Pi's is. */
function redistribute(v1: boolean[][], v2: boolean[][]): [boolean[][], boolean[][]] {
  const a = [...v1], b = [...v2];
  const out: boolean[][] = [];
  while (a.length && b.length) out.unshift([...a.shift()!, ...b.shift()!]);
  return a.length ? [out, a] : [out, b];
}

/** core.rb spread: the Euclidean distribution of `accents` over `size` steps. `rotate` moves each pass
 *  until the first step is an accent (rotate! and the decrement, as Sonic Pi does it). Numeric rotate only;
 *  its absolute value counts. */
export function spread(accents: number, size: number, rotate?: number): boolean[] {
  const n = Math.trunc(accents), len = Math.trunc(size);
  // Sonic Pi: [[true]] * -1 raises "negative argument"; without this check the loop below never ends.
  if (n < 0) throw new TheoryError("num_accents must be 0 or more");
  if (len > MAX_SPREAD_SIZE) throw new TheoryError(`spread size must be at most ${MAX_SPREAD_SIZE}`);
  // Sonic Pi returns early for these two, before any rotation: all accents, or none (rotate! would never
  // reach an accent in the second case).
  if (n >= len) return Array(Math.max(0, len)).fill(true);
  if (n === 0) return Array(Math.max(0, len)).fill(false);
  let v1: boolean[][] = Array.from({ length: n }, () => [true]);
  let v2: boolean[][] = Array.from({ length: len - n }, () => [false]);
  [v1, v2] = redistribute(v1, v2);
  while (v2.length > 1) [v1, v2] = redistribute(v1, v2);
  let res = [...v1, ...v2].flat();
  if (rotate !== undefined && Number.isFinite(rotate)) {
    let left = Math.abs(rotate);
    if (!(left <= MAX_ROTATE)) throw new TheoryError(`rotate must be within ${MAX_ROTATE}`);
    // rotate! moves the first step to the end, one step at a time. After t steps the first step is
    // res[t mod len], so count those steps without copying the list each time: the same result.
    let t = 0;
    while (left > 0) {
      t += 1;
      if (res[t % res.length] === true) left -= 1;
    }
    const at = t % res.length;
    res = [...res.slice(at), ...res.slice(0, at)];
  }
  return res;
}

/** The most rotations spread may do (a bar's worth of steps, many times over). */
const MAX_ROTATE = 1000;
/** The longest pattern spread may make (a deviation: Sonic Pi has no limit, and an unshift-built list is
 *  quadratic in its size). */
const MAX_SPREAD_SIZE = 4096;
