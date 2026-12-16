// A synth track's sound: which synth plays and its parameters (Track.params, with optional
// random ranges in Track.rrandParams). Pure functions returning `updateTrack` patches.

import type { Track } from "./types";
import { findSynth, type SynthDefinition, type SynthParam } from "../data/synths";
import { MAIN_PARAMS } from "../data/synthMeta";

const clamp = (v: number, p: SynthParam) => Math.min(p.max, Math.max(p.min, v));

/** Patch for switching `track` to synth `name`: parameters the new synth also has are kept
 *  (clamped to its ranges), the others dropped — no stale values from the old synth. */
export function changeSynth(track: Track, name: string): Partial<Track> {
  const def = findSynth(name);
  if (!def) return { synth: name, params: { ...track.params }, rrandParams: { ...track.rrandParams } };
  const param = (key: string) => def.params.find((p) => p.key === key);
  const params: Record<string, number> = {};
  for (const [key, v] of Object.entries(track.params)) {
    const p = param(key);
    if (p) params[key] = clamp(v, p);
  }
  const rrandParams: Record<string, [number, number]> = {};
  for (const [key, [lo, hi]] of Object.entries(track.rrandParams)) {
    const p = param(key);
    if (p) rrandParams[key] = [clamp(lo, p), clamp(hi, p)];
  }
  return { synth: name, params, rrandParams };
}

/** The value a parameter plays with: the track's, or the synth's default. */
export function paramValue(track: Track, def: SynthDefinition, key: string): number {
  return track.params[key] ?? def.params.find((p) => p.key === key)?.default ?? 0;
}

export function setParam(track: Track, key: string, value: number): Partial<Track> {
  return { params: { ...track.params, [key]: value } };
}

/** Back to the synth's default (also drops a random range on it). */
export function resetParam(track: Track, key: string): Partial<Track> {
  const params = { ...track.params };
  const rrandParams = { ...track.rrandParams };
  delete params[key];
  delete rrandParams[key];
  return { params, rrandParams };
}

/** The Inspector's up-front sliders, in MAIN_PARAMS order. */
export function mainParams(def: SynthDefinition): SynthParam[] {
  return MAIN_PARAMS.flatMap((key) => def.params.filter((p) => p.key === key));
}

/** Everything else the synth accepts, under "More" (synthdef order). */
export function moreParams(def: SynthDefinition): SynthParam[] {
  return def.params.filter((p) => !MAIN_PARAMS.includes(p.key));
}
