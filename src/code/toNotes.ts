// A code region as piano-roll notes (the "convert to notes" action). The notes play what the code plays:
// each note stores every param the expansion gave it, with velocity 1, so the sequencer sends the same args
// (amp is the note's amp × velocity: sequencer.rs synth_msg). Stored values override the track's knobs, so
// the track's stored params are reported as no longer affecting the converted notes.
//
// Times must land on the piano roll's grid (16 steps a bar): a time off it is refused, not rounded. Float
// drift in the times is absorbed (1e-9 of a step). Pitches are kept exactly. A track switches its synth only
// when the region is the track's only content; otherwise the conversion is refused.

import { defaultsOf, expandRegion } from "./expand";
import type { TableState } from "./randomTable";
import type { Note, Project, Region, Track } from "../project/types";

const STEPS_PER_BAR = 16;
const GRID_TOLERANCE = 1e-9;

export type ToNotes =
  | { ok: true; notes: Note[]; bars: number; synth: string; switchSynth: boolean; overridden: string[] }
  | { ok: false; refusals: string[] };

export function codeToNotes(p: Project, r: Region, t: Track, table: TableState): ToNotes {
  const refuse = (...refusals: string[]): ToNotes => ({ ok: false, refusals });
  const code = r.code;
  if (!code) return refuse("the region has no code");
  if (code.valid === null) return refuse("the code has never been valid");
  if ((code.offsetBars ?? 0) > 0) return refuse("it is the right half of a split: the conversion does not handle split regions yet");
  if (table.status !== "ready") {
    return refuse(table.status === "error"
      ? `the random table did not load: ${table.message}`
      : "the random table is not loaded yet: open the code editor or press Play once, then convert again");
  }

  const bpb = p.timeSignature[0];
  const exp = expandRegion({
    valid: code.valid, seed: code.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
    synth: t.synth, table: table.table,
  });
  if (exp.error) return refuse(exp.error);
  if (exp.passErrors.length) return refuse(...exp.passErrors.map((e) => `pass ${e.pass + 1}: ${e.message}`));

  const stepsPerBeat = STEPS_PER_BAR / bpb;
  const notes: Note[] = [];
  for (const [i, e] of exp.events.entries()) {
    const at = e.beat * stepsPerBeat;
    const step = Math.round(at);
    if (Math.abs(at - step) > GRID_TOLERANCE) {
      return refuse(`note ${i + 1} at beat ${e.beat} is off the 16th-note grid (a ${p.timeSignature[0]}/${p.timeSignature[1]} bar has ${STEPS_PER_BAR} steps)`);
    }
    // The sequencer removes note and out_bus from the params it sends (sequencer.rs synth_msg).
    const params = Object.fromEntries(Object.entries(e.params).filter(([k]) => k !== "note" && k !== "out_bus"));
    // The length (attack, decay, sustain and release) ends at the region's end, as the expansion's notes do.
    const wanted = ((params.attack ?? 0) + (params.decay ?? 0) + (params.sustain ?? 0) + (params.release ?? 0)) * stepsPerBeat;
    // At least one step, so a note with no length is still on the roll; never past the region's end.
    const length = Math.min(Math.max(1, wanted), r.lengthBars * STEPS_PER_BAR - step);
    notes.push({ id: `c${i}`, step, duration: length, note: e.note, velocity: 1, params, rrandParams: {} });
  }

  const synths = [...new Set(exp.events.map((e) => e.synth))];
  if (synths.length > 1) {
    return refuse(`the notes use more than one synth (${synths.join(", ")}): a track plays one synth, so split the region by synth first`);
  }
  const synth = synths[0] ?? t.synth;
  const switchSynth = synth !== t.synth;
  if (switchSynth) {
    const others = p.regions.filter((x) => x.trackId === t.id && x.id !== r.id);
    if (others.length) {
      return refuse(`the track holds other regions, so its synth cannot switch to ${synth}: move this region to a track of its own first`);
    }
  }
  return {
    ok: true,
    notes,
    bars: r.lengthBars,
    synth,
    switchSynth,
    // Only the synth's own params: a key the synth lacks is never sent, so the knob still applies.
    overridden: notes.length ? Object.keys(t.params).filter((k) => k in (defaultsOf(synth) ?? {})) : [],
  };
}

/** The project with the region as notes: the code goes, its pattern holds the notes over the region's length,
 *  and the track takes the synth when the conversion says so. */
export function regionAsNotes(p: Project, r: Region, t: Track, c: Extract<ToNotes, { ok: true }>): Project {
  const converted: Region = { ...r, pattern: { ...r.pattern, bars: c.bars, steps: c.bars * STEPS_PER_BAR, notes: c.notes } };
  delete converted.code;
  return {
    ...p,
    tracks: p.tracks.map((x) => (x.id === t.id && c.switchSynth ? { ...x, synth: c.synth } : x)),
    regions: p.regions.map((x) => (x.id === r.id ? converted : x)),
  };
}
