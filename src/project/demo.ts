// Demo song shown on first launch: 8 bars, 4 tracks.

import { emptyPattern, newId, TRACK_COLORS, type Note, type Pattern, type Project, type Track } from "./types";

function track(partial: Partial<Track> & Pick<Track, "name" | "kind">, i: number): Track {
  return {
    id: newId("trk"),
    color: TRACK_COLORS[i % TRACK_COLORS.length],
    synth: "beep",
    sample: "bd_haus",
    fxChain: [],
    volumeDb: -6,
    pan: 0,
    mute: false,
    solo: false,
    params: {},
    rrandParams: {},
    ...partial,
  };
}

function notes(list: [step: number, note: number, duration: number][], velocity = 0.8): Note[] {
  return list.map(([step, note, duration]) => ({
    id: newId("n"), step, note, duration, velocity, params: {}, rrandParams: {},
  }));
}

function steps(bars: number, active: number[]): Pattern {
  const p = emptyPattern(bars);
  for (const s of active) p.activeSteps[s] = true;
  return p;
}

export function makeDemoProject(): Project {
  const kick = track({ name: "Kick", kind: "sample", sample: "bd_haus", volumeDb: -4 }, 1);
  const hats = track({ name: "Hats", kind: "sample", sample: "drum_cymbal_closed", volumeDb: -12, pan: 0.2 }, 5);
  const bass = track({ name: "Bass", kind: "synth", synth: "tb303", params: { cutoff: 80, release: 0.2 } }, 0);
  const lead = track({ name: "Lead", kind: "synth", synth: "prophet", volumeDb: -10, params: { cutoff: 95, release: 0.4 } }, 2);

  // Bass: one-bar line in C minor (C2 = 36)
  const bassPattern: Pattern = {
    ...emptyPattern(1),
    notes: notes([[0, 36, 2], [3, 36, 1], [6, 39, 2], [8, 36, 2], [11, 43, 1], [12, 41, 2], [14, 39, 2]]),
  };
  // Lead: two-bar phrase (C4 = 60)
  const leadPattern: Pattern = {
    ...emptyPattern(2),
    notes: notes([[0, 72, 4], [4, 70, 2], [6, 67, 6], [16, 68, 4], [20, 67, 2], [22, 63, 8]], 0.7),
  };

  return {
    name: "Untitled",
    bpm: 120,
    timeSignature: [4, 4],
    key: { root: "C", scale: "minor" },
    lengthBars: 32,
    cycle: { on: true, startBar: 0, endBar: 8 },
    tracks: [kick, hats, bass, lead],
    regions: [
      { id: newId("rgn"), trackId: kick.id, name: "Kick", startBar: 0, lengthBars: 8, pattern: steps(1, [0, 4, 8, 12]) },
      { id: newId("rgn"), trackId: hats.id, name: "Hats", startBar: 2, lengthBars: 6, pattern: steps(1, [2, 6, 10, 14]) },
      { id: newId("rgn"), trackId: bass.id, name: "Bassline", startBar: 0, lengthBars: 4, pattern: bassPattern },
      { id: newId("rgn"), trackId: bass.id, name: "Bassline", startBar: 4, lengthBars: 4, pattern: structuredClone(bassPattern) },
      { id: newId("rgn"), trackId: lead.id, name: "Lead", startBar: 4, lengthBars: 4, pattern: leadPattern },
    ],
  };
}
