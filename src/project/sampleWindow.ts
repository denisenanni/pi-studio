// What a sample track plays, for the waveform: the window (Start to Finish), the direction, the part of the file
// that every hit actually hears, and which handles may move. Built on sampleSend, the same values playback,
// bounce and the export use, so the picture cannot disagree with the sound. Pure: no UI, no engine.

import { sampleSend, type SampleFacts } from "./sampleControls";
import { windowOf } from "./sampleRate";
import type { Pattern, Project, Track } from "./types";

/** A part of the file, as fractions 0 to 1 (from <= to), and the way it plays through (reverse: from `to` back to `from`). */
export type Part = { from: number; to: number; reverse: boolean };

export type WindowState = {
  /** The track's window as stored (0 to 1). */
  start: number;
  finish: number;
  /** The way the window plays through: true backwards, false forwards, null when the hits play both ways or the
   *  direction is drawn at random. Without any hit, the track's own values (see playsBackwards). */
  reverse: boolean | null;
  /** Why a handle cannot be dragged, per handle. Absent = the handle works. */
  lock: { start?: string; finish?: string };
  /** The part every hit hears, when all the hits agree on it; null when it is not one known value. */
  heard: Part | null;
  /** Why `heard` is null, or other things the user should know; empty when all is plain. */
  notes: string[];
};

const KEYS_ENVELOPE = ["attack", "decay", "sustain", "release"] as const;

/** The window state of a sample track in its song: `patterns` are the patterns of its regions (none: the track alone). */
export function windowState(t: Track, patterns: Pattern[], project: Project, facts: SampleFacts): WindowState {
  const stored = windowOf(t.params);
  const reverse = playsBackwards(t.params.rate ?? 1, stored.start, stored.finish);
  const notes: string[] = [];
  const lock: WindowState["lock"] = {};
  const beatSec = 60 / project.bpm;

  // A random range on Start or Finish replaces the value on every hit that draws it: the handle cannot move it.
  // Every hit: its region's pattern and its step (undefined for a track with no regions: the track's own values).
  const hits: { pattern?: Pattern; step?: number }[] = patterns.length
    ? patterns.flatMap((p) => p.activeSteps.flatMap((on, s) => (on ? [{ pattern: p, step: s }] : [])))
    : [{}];
  const rangeKeys = (h: { pattern?: Pattern; step?: number }) => [
    ...Object.keys(t.rrandParams),
    ...Object.keys((h.step !== undefined && h.pattern?.stepRrandParams[h.step]) || {}),
  ];
  const everyRange = [...new Set(hits.flatMap(rangeKeys))];
  if (everyRange.includes("start")) lock.start = "Start is a random range";
  if (everyRange.includes("finish")) lock.finish = "Finish is a random range";

  // A song with Start at or after Finish (loaded, or typed in the boxes): one handle cannot pass the other.
  if (stored.start >= stored.finish) {
    lock.start ??= "Start is after Finish: fix it in the boxes";
    lock.finish ??= "Start is after Finish: fix it in the boxes";
  }

  // Each hit's own Start or Finish: the handles change the track's values, and the panel says so.
  const hitSets = hits.some((h) => {
    const own = h.pattern?.stepParams[h.step ?? -1] ?? {};
    return own.start !== undefined || own.finish !== undefined;
  });
  if (hitSets) notes.push("Some hits set their own Start or Finish: the handles change the track's values only.");

  // The part each hit hears: one part, or unknown (a random draw), or empty (Start not before Finish).
  const hears: Hear[] = [];
  for (const h of hits) {
    const hit = h.step === undefined ? {} : (h.pattern?.stepParams[h.step] ?? {});
    const randomKeys = [...new Set(rangeKeys(h))];
    const send = sampleSend(t, h.pattern, hit, project, facts, randomKeys);
    hears.push(heardPart(send.params, randomKeys, facts, beatSec));
  }
  let heard: Part | null = null;
  if (hears.some((h) => h.kind === "unknown")) {
    notes.push("The sample's length is not one known value (a random rate, envelope or window), so only the window is dimmed.");
  } else if (hears.some((h) => h.kind === "empty")) {
    notes.push("A hit's window is empty (its Start equals its Finish), so it plays nothing.");
  } else if (hears.length) {
    const parts = hears.map((h) => (h as { kind: "part"; part: Part }).part);
    if (parts.every((p) => sameParts(p, parts[0]))) heard = parts[0];
    else notes.push("The hits play different parts of the sample, so only the window is dimmed.");
  }
  return { start: stored.start, finish: stored.finish, reverse: direction(hears, reverse), lock, heard, notes };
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
