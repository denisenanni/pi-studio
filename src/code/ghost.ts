// The notes a code region plays, for display only (ghost notes). Same expansion as the sequencer uses, with
// the region's own budgets: the song's shared budget can make a late region silent in playback, which the
// song's bounce warning reports.

import { expandRegion, MAX_REGION_EVENTS, MAX_REGION_STEPS, type Expansion, type ExpandInput } from "./expand";
import type { Region, Track } from "../project/types";

/** A random seed (a whole number up to 99,999) that differs from `previous`: New seed and a new region. */
export function newSeed(previous: number): number {
  let s: number;
  do s = 1 + Math.floor(Math.random() * 99_999); while (s === previous);
  return s;
}

export const STARTER_CODE = "play 60\nsleep 1\nplay 64\nsleep 1\nplay 67\nsleep 1\nplay 72\nsleep 1\n";

/** The expansion of a code region: its notes in beats from the region's start, and its errors. */
export function ghostOf(region: Region, track: Track, beatsPerBar: number, table: ExpandInput["table"]): Expansion | null {
  const code = region.code;
  if (!code) return null;
  return expandRegion({
    valid: code.valid, seed: code.seed, passBeats: region.pattern.bars * beatsPerBar,
    regionBeats: region.lengthBars * beatsPerBar, offsetBeats: (code.offsetBars ?? 0) * beatsPerBar,
    synth: track.synth, table, eventBudget: MAX_REGION_EVENTS, stepBudget: MAX_REGION_STEPS,
  });
}
