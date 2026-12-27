// What a sample track plays, for the waveform: the window (Start to Finish), the direction, the part of the file
// that every hit actually hears, which handles may move, and the part a random Start or Finish can reach. Built on
// sampleSend, the same values playback, bounce and the export use, so the picture cannot disagree with the sound.
// Pure: no UI, no engine.

import { sampleSend, type SampleFacts } from "./sampleControls";
import { windowOf } from "./sampleRate";
import type { Pattern, Project, RrandRange, Track } from "./types";

/** A part of the file, as fractions 0 to 1 (from <= to), and the way it plays through (reverse: from `to` back to `from`). */
export type Part = { from: number; to: number; reverse: boolean };

/** A span of the file as fractions 0 to 1 (from <= to), without a direction. */
export type Span = { from: number; to: number };

/** Where a random Start or Finish can put the played part. `possible`: what some draw may play (null: no part can be
 *  drawn truthfully). `sure`: what every draw plays (null: the draws share no part). */
export type RangeBand = { possible: Span | null; sure: Span | null };

export type WindowState = {
  /** The track's window as stored (0 to 1). With a random range this is the value the range overrides. */
  start: number;
  finish: number;
  /** The way the window plays through: true backwards, false forwards, null when the hits play both ways or the
   *  direction is drawn at random. Without any hit, the track's own values (see playsBackwards). */
  reverse: boolean | null;
  /** Why a handle cannot be dragged, per handle, in plain words (the range, when there is one). Absent = it works. */
  lock: { start?: string; finish?: string };
  /** The part every hit hears, when all the hits agree on it; null when it is not one known value. */
  heard: Part | null;
  /** Set when Start or Finish is a random range: what is drawn instead of `heard`. Null otherwise. */
  band: RangeBand | null;
  /** Short plain lines about what is drawn and why. */
  notes: string[];
};

const KEYS_ENVELOPE = ["attack", "decay", "sustain", "release"] as const;

type HitRef = { pattern?: Pattern; step?: number };

/** The range a hit draws for Start or Finish: the hit's own, else the track's. Undefined: the value is not random. */
function rangeOf(t: Track, h: HitRef, key: "start" | "finish"): RrandRange | undefined {
  const own = h.step !== undefined ? h.pattern?.stepRrandParams[h.step]?.[key] : undefined;
  const r = own ?? t.rrandParams[key];
  // A range is the same set of values whichever way its two ends are written.
  return r && [Math.min(r[0], r[1]), Math.max(r[0], r[1])];
}

const pctText = (v: number) => String(Math.round(v * 1000) / 10);

/** What the lock says about a handle: the range when every hit draws the same one. */
function rangeText(t: Track, hits: HitRef[], key: "start" | "finish"): string | undefined {
  const rs = hits.map((h) => rangeOf(t, h, key));
  if (rs.every((r) => r === undefined)) return undefined;
  if (rs.some((r) => r === undefined)) return "random on some hits only";
  const [lo, hi] = rs[0]!;
  if (rs.every((r) => r![0] === lo && r![1] === hi)) return `random ${pctText(lo)}–${pctText(hi)}%`;
  return "random, different on each hit";
}

/** The window state of a sample track in its song: `patterns` are the patterns of its regions (none: the track alone). */
export function windowState(t: Track, patterns: Pattern[], project: Project, facts: SampleFacts): WindowState {
  const stored = windowOf(t.params);
  const reverse = playsBackwards(t.params.rate ?? 1, stored.start, stored.finish);
  const notes: string[] = [];
  const lock: WindowState["lock"] = {};
  const beatSec = 60 / project.bpm;

  // Every hit: its region's pattern and its step (undefined for a track with no regions: the track's own values).
  const hits: HitRef[] = patterns.length
    ? patterns.flatMap((p) => p.activeSteps.flatMap((on, s) => (on ? [{ pattern: p, step: s }] : [])))
    : [{}];

  // A random range on Start or Finish replaces the value on every hit that draws it: the handle cannot move it.
  for (const key of ["start", "finish"] as const) {
    const text = rangeText(t, hits, key);
    if (text !== undefined) lock[key] = text;
  }

  // A song with Start at or after Finish (loaded, or typed in the boxes): one handle cannot pass the other.
  if (stored.start >= stored.finish) {
    lock.start ??= "after Finish, fix it in the boxes";
    lock.finish ??= "after Finish, fix it in the boxes";
  }

  // Each hit's own Start or Finish: the handles change the track's values, and the panel says so.
  const hitSets = hits.some((h) => {
    const own = h.pattern?.stepParams[h.step ?? -1] ?? {};
    return own.start !== undefined || own.finish !== undefined;
  });
  if (hitSets) notes.push("Some hits set their own Start or Finish; the handles change only the track.");

  if (hits.some((h) => rangeOf(t, h, "start") || rangeOf(t, h, "finish"))) {
    const r = rangeDraw(t, hits, project, facts);
    return { start: stored.start, finish: stored.finish, reverse: r.reverse, lock, heard: null, band: r.band, notes: [...notes, ...r.notes] };
  }

  // The part each hit hears: one part, or unknown (a random rate or envelope), or empty (Start not before Finish).
  const hears: Hear[] = [];
  for (const h of hits) {
    const hit = h.step === undefined ? {} : (h.pattern?.stepParams[h.step] ?? {});
    const randomKeys = [...new Set(rangeKeysOf(t, h))];
    const send = sampleSend(t, h.pattern, hit, project, facts, randomKeys);
    hears.push(heardPart(send.params, randomKeys, facts, beatSec));
  }
  let heard: Part | null = null;
  if (hears.some((h) => h.kind === "unknown")) {
    notes.push("The play length varies, so only the window is dimmed.");
  } else if (hears.some((h) => h.kind === "empty")) {
    notes.push("A hit's window is empty (Start equals Finish), so it plays nothing.");
  } else if (hears.length) {
    const parts = hears.map((h) => (h as { kind: "part"; part: Part }).part);
    if (parts.every((p) => sameParts(p, parts[0]))) heard = parts[0];
    else notes.push("Hits play different parts, so only the window is dimmed.");
  }
  return { start: stored.start, finish: stored.finish, reverse: direction(hears, reverse), lock, heard, band: null, notes };
}

/** The keys a hit draws at random: the track's and the hit's own. */
function rangeKeysOf(t: Track, h: HitRef): string[] {
  return [
    ...Object.keys(t.rrandParams),
    ...Object.keys((h.step !== undefined && h.pattern?.stepRrandParams[h.step]) || {}),
  ];
}

type Draw = { ok: true; sure: Span; possible: Span; reverse: boolean } | { ok: false; why: string };

/** One hit's draws for its Start range and Finish range. Start strictly before Finish in every draw plays forwards; Start
 *  strictly after Finish in every draw plays the file back down. Anything in between has no one part to draw. */
function drawHit(sR: RrandRange, fR: RrandRange, rateNegative: boolean): Draw {
  const [sLo, sHi] = sR;
  const [fLo, fHi] = fR;
  if (sHi < fLo) return { ok: true, sure: { from: sHi, to: fLo }, possible: { from: sLo, to: fHi }, reverse: rateNegative };
  if (sLo > fHi) return { ok: true, sure: { from: fHi, to: sLo }, possible: { from: fLo, to: sHi }, reverse: !rateNegative };
  return { ok: false, why: "Start and Finish meet in some draws, so no part is marked." };
}

/** The band for a track whose Start or Finish is a random range: what every hit plays, and what some hit may play. */
function rangeDraw(t: Track, hits: HitRef[], project: Project, facts: SampleFacts):
  { band: RangeBand; reverse: boolean | null; notes: string[] } {
  const nothing = (why: string) => ({ band: { possible: null, sure: null }, reverse: null, notes: [why] });
  const draws: Extract<Draw, { ok: true }>[] = [];
  for (const h of hits) {
    const hit = h.step === undefined ? {} : (h.pattern?.stepParams[h.step] ?? {});
    const randomKeys = [...new Set(rangeKeysOf(t, h))];
    if (["rate", ...KEYS_ENVELOPE].some((k) => randomKeys.includes(k))) {
      return nothing("The play length varies (a random rate or envelope), so no part is marked.");
    }
    const p = sampleSend(t, h.pattern, hit, project, facts, randomKeys).params;
    // An explicit sustain ends the sound on its own clock, so a longer or shorter window changes the share heard.
    if ((p.sustain ?? -1) >= 0) return nothing("The play length varies with the range, so no part is marked.");
    const sR = rangeOf(t, h, "start") ?? [p.start ?? 0, p.start ?? 0];
    const fR = rangeOf(t, h, "finish") ?? [p.finish ?? 1, p.finish ?? 1];
    const d = drawHit(sR, fR, (p.rate ?? 1) < 0);
    if (!d.ok) return nothing(d.why);
    draws.push(d);
  }
  const possible: Span = {
    from: Math.min(...draws.map((d) => d.possible.from)),
    to: Math.max(...draws.map((d) => d.possible.to)),
  };
  const from = Math.max(...draws.map((d) => d.sure.from));
  const to = Math.min(...draws.map((d) => d.sure.to));
  const sure: Span | null = from < to ? { from, to } : null;
  const ways = new Set(draws.map((d) => d.reverse));
  const reverse = ways.size === 1 ? [...ways][0] : null;
  return {
    band: { possible, sure },
    reverse,
    notes: reverse === null ? ["Hits play both ways, so no arrows are drawn."] : [],
  };
}

type Hear = { kind: "part"; part: Part } | { kind: "unknown" } | { kind: "empty" };

/** The engine's own rule: a negative rate runs the window back, and so does Start after Finish; both together cancel. */
export function playsBackwards(rate: number, start: number, finish: number): boolean {
  return (rate < 0) !== (start > finish);
}

/** The part of the file one hit hears, from the values it sends (see Hear). */
function heardPart(params: Record<string, number>, randomKeys: string[], facts: SampleFacts, beatSec: number): Hear {
  if (["rate", ...KEYS_ENVELOPE, "start", "finish"].some((k) => randomKeys.includes(k))) return { kind: "unknown" };
  const start = params.start ?? 0;
  const finish = params.finish ?? 1;
  const rate = Math.abs(params.rate ?? 1);
  if (start === finish || !(rate > 0)) return { kind: "empty" };
  const lo = Math.min(start, finish);
  const hi = Math.max(start, finish);
  const dur = facts.frames / facts.sample_rate;
  if (!(dur > 0)) return { kind: "empty" };
  const play = (dur * (hi - lo)) / rate;   // seconds the window takes (the engine's own duration, made positive)
  const sustain = params.sustain ?? -1;
  // Auto sustain fills the play time, so the whole window is heard; an explicit one ends the sound when the envelope does.
  const envelope = sustain < 0 ? play : ((params.attack ?? 0) + (params.decay ?? 0) + sustain + (params.release ?? 0)) * beatSec;
  const share = Math.min(1, envelope / play);
  const reverse = playsBackwards(params.rate ?? 1, start, finish);
  // Forward plays from the low end; backwards plays from the high end down.
  const part: Part = reverse
    ? { from: hi - share * (hi - lo), to: hi, reverse }
    : { from: lo, to: lo + share * (hi - lo), reverse };
  return { kind: "part", part };
}

/** One direction for the track as a whole: the hits' own when they all agree, otherwise null (not one value). */
function direction(hears: Hear[], trackReverse: boolean): boolean | null {
  if (hears.length === 0) return trackReverse;
  if (hears.some((h) => h.kind === "unknown")) return null;
  const parts = hears.flatMap((h) => (h.kind === "part" ? [h.part] : []));
  if (parts.length === 0) return trackReverse;
  return parts.every((p) => p.reverse === parts[0].reverse) ? parts[0].reverse : null;
}

function sameParts(a: Part, b: Part): boolean {
  return Math.abs(a.from - b.from) < 1e-9 && Math.abs(a.to - b.to) < 1e-9 && a.reverse === b.reverse;
}
