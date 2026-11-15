// Small, deterministic project builders for tests (fixed ids, no Date.now()).
import { emptyPattern, type Note, type Pattern, type Project, type Region, type Track } from "../project/types";

export function synthTrack(id: string, over: Partial<Track> = {}): Track {
  return {
    id, name: id, color: "#3fa7d6", kind: "synth", synth: "beep", sample: "bd_haus",
    fxChain: [], volumeDb: 0, pan: 0, mute: false, solo: false, params: {}, rrandParams: {}, ...over,
  };
}

export function sampleTrack(id: string, sample = "bd_haus", over: Partial<Track> = {}): Track {
  return synthTrack(id, { kind: "sample", sample, ...over });
}

export function note(step: number, midi: number, duration = 1, velocity = 0.8): Note {
  return { id: `n${step}_${midi}`, step, note: midi, duration, velocity, params: {}, rrandParams: {} };
}

/** A pattern of `bars` bars at 16 steps per bar with the given notes. */
export function notePattern(bars: number, notes: Note[]): Pattern {
  return { ...emptyPattern(bars), notes };
}

/** A drum pattern with hits on the given steps. */
export function hitPattern(bars: number, steps: number[]): Pattern {
  const p = emptyPattern(bars);
  for (const s of steps) p.activeSteps[s] = true;
  return p;
}

export function region(id: string, trackId: string, startBar: number, lengthBars: number, pattern: Pattern, over: Partial<Region> = {}): Region {
  return { id, trackId, name: id, startBar, lengthBars, pattern, ...over };
}

export function project(tracks: Track[], regions: Region[], over: Partial<Project> = {}): Project {
  return {
    name: "Test", bpm: 120, timeSignature: [4, 4], key: { root: "C", scale: "major" }, lengthBars: 16,
    cycle: { on: false, startBar: 0, endBar: 4 }, tracks, regions, ...over,
  };
}
