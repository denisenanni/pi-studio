// The proof song for the sample controls: every case on a mono and a stereo sample, one hit per track, one bar per
// hit, at 120 bpm. docs/examples/sample-controls.rb is its export; the Sonic Pi log of that file is compared with the
// expected values in fixtures/sample-proof.expected.json.

import { emptyPattern, type Project, type Track, type Region } from "./types";

export type ProofCase = { id: string; label: string; track: Record<string, number>; hit?: Record<string, number>; stretch?: boolean };

export const PROOF_CASES: ProofCase[] = [
  { id: "rate", label: "rate 2", track: { rate: 2 } },
  { id: "reverse", label: "negative rate -1 (Reverse at speed 1)", track: { rate: -1 } },
  { id: "rpitch", label: "rpitch: track +3, hit +2 (sum +5)", track: { rpitch: 3 }, hit: { rpitch: 2 } },
  { id: "stretch", label: "beat_stretch to one bar", track: {}, stretch: true },
  { id: "stretch-pitch-reverse", label: "beat_stretch, rpitch -5, negative rate -0.5", track: { rpitch: -5, rate: -0.5 }, stretch: true },
  { id: "envelope", label: "envelope in beats: attack 1, decay 0.5, sustain 2, release 0.5", track: { attack: 1, decay: 0.5, sustain: 2, release: 0.5 } },
  { id: "lpf", label: "lowpass note 90", track: { lpf: 90 } },
  { id: "hpf", label: "highpass note 40", track: { hpf: 40 } },
  { id: "window", label: "start 0.25, finish 0.75", track: { start: 0.25, finish: 0.75 } },
  { id: "window-envelope", label: "start 0.25, finish 0.75, attack 0.5, release 0.5", track: { start: 0.25, finish: 0.75, attack: 0.5, release: 0.5 } },
  { id: "window-filter", label: "start 0.25, finish 0.75, lowpass 90", track: { start: 0.25, finish: 0.75, lpf: 90 } },
  { id: "window-reverse", label: "start 0.25, finish 0.75, negative rate -1", track: { start: 0.25, finish: 0.75, rate: -1 } },
];

/** The two samples, with their length and channels as the bundled FLAC files have them (44.1 kHz). */
export const PROOF_SAMPLES = [
  { name: "drum_heavy_kick", kind: "mono", frames: 11913, sample_rate: 44100, channels: 1 },
  { name: "loop_amen", kind: "stereo", frames: 77321, sample_rate: 44100, channels: 2 },
] as const;

/** The track and hit for case i on sample j: case i, sample j is bar 2i + j. */
export function proofTrackId(c: ProofCase, sample: (typeof PROOF_SAMPLES)[number]): string {
  return `${c.id}-${sample.kind}`;
}

export function proofProject(): Project {
  const tracks: Track[] = [];
  const regions: Region[] = [];
  PROOF_CASES.forEach((c, i) => {
    PROOF_SAMPLES.forEach((s, j) => {
      const id = proofTrackId(c, s);
      tracks.push({
        id, name: id, color: "#3fa7d6", kind: "sample", synth: "beep", sample: s.name,
        fxChain: [], volumeDb: 0, pan: 0, mute: false, solo: false,
        params: { ...c.track }, rrandParams: {}, stretch: c.stretch ?? false,
      });
      const pattern = emptyPattern(1);
      pattern.activeSteps[0] = true;
      if (c.hit) pattern.stepParams[0] = { ...c.hit };
      regions.push({ id: `r-${id}`, trackId: id, name: id, startBar: 2 * i + j, lengthBars: 1, pattern });
    });
  });
  return {
    name: "Sample controls proof", bpm: 120, timeSignature: [4, 4], key: { root: "C", scale: "major" },
    lengthBars: 2 * PROOF_CASES.length, cycle: { on: false, startBar: 0, endBar: 4 }, tracks, regions,
  };
}
