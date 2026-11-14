// Loop stretching (Sonic Pi's `beat_stretch`): a sample plays at the rate that makes it last exactly
// its pattern length, so loops stay locked to the grid at any tempo.

import { ALL_SAMPLES } from "../data/samples";
import type { Pattern, Project, Track } from "./types";

export function isLoopSample(name: string): boolean {
  return name.startsWith("loop_") || ALL_SAMPLES.find((s) => s.name === name)?.category === "loop";
}

export function stretchEnabled(t: Track): boolean {
  return t.kind === "sample" && (t.stretch ?? isLoopSample(t.sample));
}

/** Playback rate so a sample of `durSec` lasts the pattern's length at the project tempo. */
export function stretchRate(durSec: number, pattern: Pattern, project: Project): number {
  const patternSec = (pattern.bars * project.timeSignature[0] * 60) / project.bpm;
  return patternSec > 0 && durSec > 0 ? durSec / patternSec : 1;
}

/** Beats for the exported `beat_stretch:` option. */
export function stretchBeats(pattern: Pattern, project: Project): number {
  return pattern.bars * project.timeSignature[0];
}
