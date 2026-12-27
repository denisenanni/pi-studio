// The proof song for imported samples: each case on a generated mono file and on the stereo "Caffè loop" file, one hit
// per track, one bar per hit, at 120 bpm. Its .rb plays the files by their full paths (rbString), so it checks the path
// writing too. The committed copy uses a placeholder home folder; the runnable copy is made on the Desktop.

import { emptyPattern, type Project, type Track, type Region } from "./types";
import type { SampleFacts } from "./sampleControls";

export type UserProofFile = { id: string; name: string; fileName: string; kind: "mono" | "stereo"; facts: SampleFacts };

/** `bars` is how long the hit's region is. A stretch hits two bars (4 s), so a 2 s file is stretched by half:
 *  one bar would be 2 s, the file's own length, and the stretch would do nothing. */
export const USER_PROOF_CASES = [
  { id: "plain", label: "plain playback", track: {} as Record<string, number>, stretch: false, bars: 1 },
  { id: "pitch", label: "pitch: rpitch +5", track: { rpitch: 5 } as Record<string, number>, stretch: false, bars: 1 },
  { id: "reverse-window", label: "reverse with start 0.25, finish 0.75 (rate -1)", track: { start: 0.25, finish: 0.75, rate: -1 } as Record<string, number>, stretch: false, bars: 1 },
  { id: "stretch", label: "stretch to two bars (4 s)", track: {} as Record<string, number>, stretch: true, bars: 2 },
  { id: "envelope", label: "envelope in beats: attack 1, decay 0.5, sustain 2, release 0.5", track: { attack: 1, decay: 0.5, sustain: 2, release: 0.5 } as Record<string, number>, stretch: false, bars: 1 },
];

/** The two files: a generated mono tone and the generated stereo loop. Both 2 s at 44.1 kHz (88200 frames). */
export const USER_PROOF_FILES: UserProofFile[] = [
  { id: "user:ea17dea1b4bc8ebd4d71c6a7cf426b80f3a41d9af4a9ae95679ca305801c713c", name: "Mono tone", fileName: "Mono tone.wav", kind: "mono", facts: { frames: 88200, sample_rate: 44100, channels: 1 } },
  { id: "user:186e2c1d880f26bebcd3ad08c5bdbc0ef754e28047cd92ab630e5a97dc096aa7", name: "Caffè loop", fileName: "Caffè loop.wav", kind: "stereo", facts: { frames: 88200, sample_rate: 44100, channels: 2 } },
];

export function userProofTrackId(c: { id: string }, f: UserProofFile): string {
  return `${c.id}-${f.kind}`;
}

/** Hits in order: each case on the mono file, then on the stereo file, one after another. */
export function userProofProject(files: UserProofFile[] = USER_PROOF_FILES): Project {
  const tracks: Track[] = [];
  const regions: Region[] = [];
  let bar = 0;
  USER_PROOF_CASES.forEach((c) => {
    files.forEach((f) => {
      const id = userProofTrackId(c, f);
      tracks.push({
        id, name: id, color: "#3fa7d6", kind: "sample", synth: "beep", sample: f.id,
        fxChain: [], volumeDb: 0, pan: 0, mute: false, solo: false,
        params: { ...c.track }, rrandParams: {}, stretch: c.stretch,
      });
      const pattern = emptyPattern(c.bars); // stretch uses the pattern's bars, so it is the region's length
      pattern.activeSteps[0] = true;
      regions.push({ id: `r-${id}`, trackId: id, name: id, startBar: bar, lengthBars: c.bars, pattern });
      bar += c.bars;
    });
  });
  return {
    name: "Imported samples proof", bpm: 120, timeSignature: [4, 4], key: { root: "C", scale: "major" },
    lengthBars: bar, cycle: { on: false, startBar: 0, endBar: 4 }, tracks, regions,
    sampleMeta: Object.fromEntries(files.map((f) => [f.id, { name: f.name, fileName: f.fileName }])),
  };
}
