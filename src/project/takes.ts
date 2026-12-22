// Putting a recorded take onto a track.
// - No region under the take → the take becomes a new region.
// - Merge (default): the take's notes are added into the region(s) it overlaps; overlapping
//   regions are joined into one that spans everything.
// - Replace: like merge, but existing notes that start inside the take's range are removed.
// Patterns of the regions involved are flattened (repeats written out) at the finest resolution.

import { emptyPattern, newId, type Note, type Pattern, type Region, type RrandRange } from "./types";

export type RecMode = "merge" | "replace";
export const REC_MODE_LABEL: Record<RecMode, string> = { merge: "Merge", replace: "Replace" };

export type Take = { startBar: number; lengthBars: number; pattern: Pattern; name: string };

const EPS = 1e-6;

/** A note or a drum hit at an absolute song position (bars). */
export type Ev =
  | { kind: "note"; at: number; dur: number; note: number; velocity: number; params: Record<string, number>; rrand: Record<string, RrandRange> }
  | { kind: "hit"; at: number; params: Record<string, number>; rrand: Record<string, RrandRange> };

/** Every note/hit a region actually plays (repeats + split offset), notes cut at the region end. */
export function expand(r: { startBar: number; lengthBars: number; patternOffset?: number; pattern: Pattern }): Ev[] {
  const p = r.pattern;
  const stepBars = p.bars / p.steps;
  const origin = r.startBar - (r.patternOffset ?? 0);
  const end = r.startBar + r.lengthBars;
  const out: Ev[] = [];
  const kFirst = Math.ceil((r.startBar - origin) / stepBars - EPS);
  const kEnd = Math.ceil((end - origin) / stepBars - EPS);
  for (let k = kFirst; k < kEnd; k++) {
    const at = origin + k * stepBars;
    const local = ((k % p.steps) + p.steps) % p.steps;
    for (const n of p.notes) {
      if (n.step !== local) continue;
      out.push({ kind: "note", at, dur: Math.min(n.duration * stepBars, end - at), note: n.note, velocity: n.velocity, params: n.params, rrand: n.rrandParams });
    }
    if (p.activeSteps[local]) out.push({ kind: "hit", at, params: p.stepParams[local] ?? {}, rrand: p.stepRrandParams[local] ?? {} });
  }
  return out;
}

const stepsPerBar = (p: Pattern) => p.steps / p.bars;

/** Whether a region sounds anywhere under the take (the same test `placeTake` uses for overlaps). */
export function overlapsTake(r: Region, take: Take): boolean {
  return r.startBar < take.startBar + take.lengthBars - EPS && r.startBar + r.lengthBars > take.startBar + EPS;
}

/** Result: regions to remove and the region to add (selected afterwards). */
export function placeTake(existing: Region[], trackId: string, take: Take, mode: RecMode): { remove: string[]; add: Region } {
  const tStart = take.startBar;
  const tEnd = take.startBar + take.lengthBars;
  const overlapping = existing.filter((r) => r.trackId === trackId && r.startBar < tEnd - EPS && r.startBar + r.lengthBars > tStart + EPS);

  if (!overlapping.length) {
    return { remove: [], add: { id: newId("rgn"), trackId, name: take.name, startBar: take.startBar, lengthBars: take.lengthBars, pattern: take.pattern } };
  }

  const start = Math.min(tStart, ...overlapping.map((r) => r.startBar));
  const end = Math.max(tEnd, ...overlapping.map((r) => r.startBar + r.lengthBars));
  const spb = Math.max(stepsPerBar(take.pattern), ...overlapping.map((r) => stepsPerBar(r.pattern)));

  let events = overlapping.flatMap(expand);
  if (mode === "replace") events = events.filter((e) => e.at < tStart - EPS || e.at >= tEnd - EPS);
  events.push(...expand({ startBar: take.startBar, lengthBars: take.lengthBars, pattern: take.pattern }));

  const lengthBars = end - start;
  const bars = Math.max(1, Math.ceil(lengthBars - EPS));
  const pattern = emptyPattern(bars, spb);
  const maxStep = Math.round(lengthBars * spb);
  const seen = new Set<string>(); // drop exact duplicates (same note on the same step)

  for (const e of events) {
    const step = Math.round((e.at - start) * spb);
    if (step < 0 || step >= maxStep) continue;
    if (e.kind === "note") {
      const key = `${step}:${e.note}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const note: Note = {
        id: newId("n"), step, note: e.note,
        duration: Math.max(1, Math.min(Math.round(e.dur * spb), pattern.steps - step)),
        velocity: e.velocity, params: e.params, rrandParams: e.rrand,
      };
      pattern.notes.push(note);
    } else {
      // Two hits on one step: keep the louder.
      const amp = e.params.amp ?? 1;
      if (pattern.activeSteps[step] && (pattern.stepParams[step]?.amp ?? 1) >= amp) continue;
      pattern.activeSteps[step] = true;
      if (Object.keys(e.params).length) pattern.stepParams[step] = e.params; else delete pattern.stepParams[step];
      if (Object.keys(e.rrand).length) pattern.stepRrandParams[step] = e.rrand;
    }
  }
  pattern.notes.sort((a, b) => a.step - b.step || a.note - b.note);

  const first = [...overlapping].sort((a, b) => a.startBar - b.startBar)[0];
  return {
    remove: overlapping.map((r) => r.id),
    add: { id: newId("rgn"), trackId, name: first.name, startBar: start, lengthBars, pattern },
  };
}
