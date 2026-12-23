// A code region as piano-roll notes (the "convert to notes" action). The notes play what the code plays.
//
// What the sequencer sends for a note is `params` with amp = params.amp × velocity (sequencer.rs synth_msg).
// Converted notes keep every expansion param (the synth's defaults and the code's options) so the note's
// args are the code's args. A note's amp in [0, 1] becomes its velocity, and params.amp is 1: the velocity
// is then the loudness the piano roll shows, and an edit to it changes the sound. An amp above 1 stays in
// the params (velocity 1).
//
// Times land on the grid of the finest steps-a-bar the notes need, 16 to 960 (a triplet is 24, 0.1 of a
// beat is 40). A time no such grid holds is refused, not rounded. Float drift up to 1e-9 of a step is absorbed.
//
// Where the notes go (placement):
//  - inPlace: every note plays the track's synth: the region converts in place.
//  - switch: one synth the track lacks, and nothing else on the track: the track takes the synth. Knobs the
//    new synth lacks are removed from the track (the notes could not send them).
//  - newTracks: several synths: the notes in the track's own synth stay in the region on the track; each
//    other synth gets a new track, with the track's fader, pan, effects, mute and solo.
//
// The track's stored knobs and random ranges that the notes now override are reported: each note stores
// its own value for every synth param, so a track knob no longer changes these notes.

import { defaultsOf, expandRegion, type TimedNote } from "./expand";
import type { TableState } from "./randomTable";
import type { Note, Project, Region, RrandRange, Track } from "../project/types";

const MIN_STEPS = 16;
const MAX_STEPS = 960;
const GRID_TOLERANCE = 1e-9;

export type Placement = "inPlace" | "switch" | "newTracks";
/** `onTrack`: the notes stay in the region on the track (its synth); otherwise they go to a new track. */
export type ConvertedPart = { synth: string; onTrack: boolean; notes: Note[]; name?: string };
export type ToNotes =
  | {
      ok: true;
      /** What the conversion was worked out from (conversionBasis): the store applies it only while this holds. */
      basis: string;
      placement: Placement;
      bars: number;
      stepsPerBar: number;
      /** inPlace and switch: one part; newTracks: one part per synth, in the order the code plays them. */
      parts: ConvertedPart[];
      /** inPlace and switch: the track's stored knobs and random ranges that the notes now override. */
      overridden: string[];
      overriddenRandom: string[];
      /** switch: the track's knobs and random ranges the new synth lacks, which the switch removes. */
      removed: string[];
    }
  | { ok: false; refusals: string[] };

function onGrid(beat: number, stepsPerBar: number, bpb: number): boolean {
  const at = (beat * stepsPerBar) / bpb;
  return Math.abs(at - Math.round(at)) <= GRID_TOLERANCE;
}

/** The smallest grid, from 16 to 960 steps a bar, on which every beat lands; or why none does. */
export function gridFor(beats: number[], bpb: number): { stepsPerBar: number } | { refusal: string } {
  for (let n = MIN_STEPS; n <= MAX_STEPS; n++) {
    if (beats.every((b) => onGrid(b, n, bpb))) return { stepsPerBar: n };
  }
  const lone = beats.findIndex((b) => {
    for (let n = MIN_STEPS; n <= MAX_STEPS; n++) if (onGrid(b, n, bpb)) return false;
    return true;
  });
  if (lone >= 0) {
    return { refusal: `note ${lone + 1} at beat ${beats[lone]} is on no grid up to ${MAX_STEPS} steps a bar, so it cannot be a note without moving it` };
  }
  return { refusal: `no grid up to ${MAX_STEPS} steps a bar holds all the notes' times together` };
}

/** One expansion event as a piano-roll note: its step, length, and the args the code sends. */
function toNote(e: TimedNote, i: number, stepsPerBar: number, bpb: number, regionSteps: number, randomKeys: string[]): Note {
  const stepsPerBeat = stepsPerBar / bpb;
  const step = Math.round((e.beat * stepsPerBar) / bpb);
  // The sequencer removes note and out_bus from the params it sends (sequencer.rs synth_msg).
  const params: Record<string, number> = Object.fromEntries(Object.entries(e.params).filter(([k]) => k !== "note" && k !== "out_bus"));
  const amp = params.amp ?? 1;
  const carried = amp >= 0 && amp <= 1;
  if (carried) params.amp = 1;
  // The length (attack, decay, sustain and release) ends at the region's end, as the expansion's notes do.
  const wanted = ((params.attack ?? 0) + (params.decay ?? 0) + (params.sustain ?? 0) + (params.release ?? 0)) * stepsPerBeat;
  // At least one step, so a note with no length is still on the roll; never past the region's end.
  const duration = Math.min(Math.max(1, wanted), regionSteps - step);
  // A track's random range is drawn after the note's fixed value (sequencer.rs resolve), so the note pins
  // the random params it has at the value the code sends.
  const rrandParams: Record<string, RrandRange> = Object.fromEntries(
    randomKeys.filter((k) => k in params).map((k) => [k, [params[k], params[k]] as RrandRange]),
  );
  return { id: `c${i}`, step, duration, note: e.note, velocity: carried ? amp : 1, params, rrandParams };
}

/** The parts of the project a conversion depends on. A conversion computed from one basis is not applied to another
 *  (after an undo, say). */
export function conversionBasis(p: Project, r: Region, t: Track): string {
  return JSON.stringify([
    r.code?.valid, r.code?.seed, r.code?.offsetBars ?? 0, r.lengthBars, r.pattern.bars, p.timeSignature,
    t.synth, t.params, t.rrandParams, p.regions.filter((x) => x.trackId === t.id && x.id !== r.id).length,
    p.tracks.map((x) => x.name),
  ]);
}

/** A name no track has: "Lead (prophet)", then "Lead (prophet) 2" if that is taken. */
function newTrackName(taken: Set<string>, base: string): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
  taken.add(name);
  return name;
}

export function codeToNotes(p: Project, r: Region, t: Track, table: TableState): ToNotes {
  const refuse = (...refusals: string[]): ToNotes => ({ ok: false, refusals });
  const code = r.code;
  if (!code) return refuse("the region has no code");
  if (code.valid === null) return refuse("the code has never been valid");
  if (table.status !== "ready") {
    return refuse(table.status === "error"
      ? `the random table did not load: ${table.message}`
      : "the random table is not loaded yet: open the code editor or press Play once, then convert again");
  }

  const bpb = p.timeSignature[0];
  // The same expansion the song plays: a split half starts at its cut, so it converts exactly its own notes.
  const exp = expandRegion({
    valid: code.valid, seed: code.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
    offsetBeats: (code.offsetBars ?? 0) * bpb, synth: t.synth, table: table.table,
  });
  if (exp.error) return refuse(exp.error);
  if (exp.passErrors.length) return refuse(...exp.passErrors.map((e) => `pass ${e.pass + 1}: ${e.message}`));

  const grid = gridFor(exp.events.map((e) => e.beat), bpb);
  if ("refusal" in grid) return refuse(grid.refusal);
  const { stepsPerBar } = grid;
  const regionSteps = r.lengthBars * stepsPerBar;

  const synths = [...new Set(exp.events.map((e) => e.synth))];
  const others = p.regions.some((x) => x.trackId === t.id && x.id !== r.id);
  const placement: Placement = synths.every((s) => s === t.synth) ? "inPlace"
    : synths.length === 1 && !others ? "switch" : "newTracks";

  const trackKnobs = Object.keys(t.params);
  const trackRandom = Object.keys(t.rrandParams);
  const notesFor = (synth: string, randomKeys: string[], events: TimedNote[]) =>
    events.map((e, i) => toNote(e, i, stepsPerBar, bpb, regionSteps, randomKeys.filter((k) => k in (defaultsOf(synth) ?? {}))));

  if (placement === "newTracks") {
    // The track's own synth stays on the track, with its knobs: its notes override them, as in place.
    const parts: ConvertedPart[] = synths.map((synth) => {
      const onTrack = synth === t.synth;
      const known = defaultsOf(synth) ?? {};
      const randomKeys = onTrack ? trackRandom.filter((k) => k in known) : [];
      return { synth, onTrack, notes: notesFor(synth, randomKeys, exp.events.filter((e) => e.synth === synth)) };
    });
    // The names are worked out here, so the dialog says what the conversion creates.
    const taken = new Set(p.tracks.map((x) => x.name));
    for (const part of parts) if (!part.onTrack) part.name = newTrackName(taken, `${t.name} (${part.synth})`);
    const own = parts.find((x) => x.onTrack);
    const known = defaultsOf(t.synth) ?? {};
    return {
      ok: true, basis: conversionBasis(p, r, t), placement, bars: r.lengthBars, stepsPerBar, parts,
      overridden: own ? trackKnobs.filter((k) => k in known) : [],
      overriddenRandom: own ? trackRandom.filter((k) => k in known) : [],
      removed: [],
    };
  }

  const synth = placement === "switch" ? synths[0] : t.synth;
  const lacks = (k: string) => !(k in (defaultsOf(synth) ?? {}));
  const removed = placement === "switch" ? [...new Set([...trackKnobs, ...trackRandom].filter(lacks))] : [];
  const keptKnobs = trackKnobs.filter((k) => !lacks(k));
  const keptRandom = trackRandom.filter((k) => !lacks(k));
  return {
    ok: true,
    basis: conversionBasis(p, r, t),
    placement,
    bars: r.lengthBars,
    stepsPerBar,
    parts: [{ synth, onTrack: true, notes: notesFor(synth, keptRandom, exp.events) }],
    // With no notes, the track's knobs change nothing that was converted, so nothing is reported.
    overridden: exp.events.length ? keptKnobs : [],
    overriddenRandom: exp.events.length ? keptRandom : [],
    removed,
  };
}

/** The project with the region converted. `newId` names the new tracks and regions of a newTracks conversion. */
export function applyConversion(
  p: Project, r: Region, t: Track, c: Extract<ToNotes, { ok: true }>,
  newId: (prefix: string) => string,
  colorAt: (index: number) => string = () => t.color,   // the store gives new tracks their own colours
): Project {
  const pattern = (notes: Note[]) => ({ ...r.pattern, bars: c.bars, steps: c.bars * c.stepsPerBar, notes });
  const plain = (): Region => {
    const { code: _code, ...rest } = r;
    return rest;
  };
  if (c.placement === "newTracks") {
    const newTracks: Track[] = c.parts.filter((x) => !x.onTrack).map((part, i) => ({
      ...t,
      id: newId("trk"),
      name: part.name ?? `${t.name} (${part.synth})`,
      color: colorAt(p.tracks.length + i),
      synth: part.synth,
      fxChain: t.fxChain.map((f) => ({ ...f, id: newId("fx") })),
      params: {},
      rrandParams: {},
    }));
    let next = 0;
    const newRegions: Region[] = c.parts.map((part) => (part.onTrack
      ? { ...plain(), pattern: pattern(part.notes) }
      : { ...plain(), id: newId("rgn"), trackId: newTracks[next++].id, pattern: pattern(part.notes) }));
    return {
      ...p,
      tracks: p.tracks.flatMap((x) => (x.id === t.id ? [x, ...newTracks] : [x])),
      regions: p.regions.flatMap((x) => (x.id === r.id ? newRegions : [x])),
    };
  }
  const synth = c.parts[0].synth;
  const known = defaultsOf(synth) ?? {};
  const keep = <V,>(src: Record<string, V>): Record<string, V> => Object.fromEntries(Object.entries(src).filter(([k]) => k in known));
  return {
    ...p,
    tracks: p.tracks.map((x) => (x.id !== t.id || c.placement !== "switch"
      ? x
      : { ...x, synth, params: keep(x.params), rrandParams: keep(x.rrandParams) })),
    regions: p.regions.map((x) => (x.id === r.id ? { ...plain(), pattern: pattern(c.parts[0].notes) } : x)),
  };
}
