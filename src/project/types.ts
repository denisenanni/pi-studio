// PiStudio project model: tracks with regions placed on a bar timeline.
// A region holds a pattern (notes or drum steps) that repeats to fill the region's length.

export type RrandRange = [number, number];

export type Note = {
  id: string;
  step: number;        // step index inside the pattern
  duration: number;    // in steps
  note: number;        // MIDI note
  velocity: number;    // 0–1
  params: Record<string, number>;
  rrandParams: Record<string, RrandRange>;
};

export type RepeatGroup = { id: string; startStep: number; endStep: number; count: number };

export type Pattern = {
  steps: number;                 // total steps across `bars` (e.g. 16 per bar)
  bars: number;                  // pattern length in bars (repeats to fill the region)
  notes: Note[];                 // synth tracks
  activeSteps: boolean[];        // sample tracks: which steps trigger
  stepParams: Record<number, Record<string, number>>;
  stepRrandParams: Record<number, Record<string, RrandRange>>;
  repeatGroups: RepeatGroup[];
};

export type TrackFx = {
  id: string;
  fxKey: string;                 // Sonic Pi FX key, e.g. "reverb"
  params: Record<string, number>; // incl. mix
  bypass?: boolean;              // plays with mix 0 (node stays, so no click/tail cut)
};

export type TrackKind = "synth" | "sample";

export type Track = {
  id: string;
  name: string;
  color: string;                 // CSS colour
  kind: TrackKind;
  synth: string;                 // Sonic Pi synth name (synth tracks), e.g. "prophet"
  sample: string;                // Sonic Pi sample name (sample tracks), e.g. "bd_haus"
  fxChain: TrackFx[];
  volumeDb: number;              // channel fader, -60 … +6
  pan: number;                   // -1 … 1
  mute: boolean;
  solo: boolean;
  params: Record<string, number>;          // instrument params (cutoff, release …)
  /** Sample tracks: play the sample at the rate that makes it last exactly the pattern length
   *  (like Sonic Pi's `beat_stretch`). Undefined = on for loop samples, off for one-shots. */
  stretch?: boolean;
  rrandParams: Record<string, RrandRange>;
};

/** A code region's Sonic Pi code (see src/code). `valid` is the last source that parsed: it is what
 *  plays while `source` has an error. `seed` is the region's stored random seed. */
/** `offsetBars`: where this region's code starts, in bars from the original region's start (a split's
 *  right half; absent or 0 for a region that was never split). */
export type CodeRegion = { source: string; valid: string | null; seed: number; offsetBars?: number };

export type Region = {
  id: string;
  trackId: string;
  name: string;
  startBar: number;              // 0-based bar position (fractional allowed with beat snap)
  lengthBars: number;
  /** Bars into the pattern where this region starts (set by split, so the right half keeps its phase). */
  patternOffset?: number;
  pattern: Pattern;
  /** Present on code regions. Their `pattern` is unused; `pattern.bars` is the pass length. */
  code?: CodeRegion;
};

/** An imported sample a song uses: its name in the library, and the file name it was imported as. */
export type SampleMeta = { name: string; fileName: string };

/** The id of an imported sample: `user:` and the SHA-256 of its content. Bundled samples have plain names. */
export const USER_SAMPLE_PREFIX = "user:";
export const isUserSample = (sample: string): boolean => sample.startsWith(USER_SAMPLE_PREFIX);

/** What a sample is called on screen: the imported name for a user sample, the name itself for a bundled one. */
export function sampleLabel(project: Pick<Project, "sampleMeta"> | undefined, sample: string): string {
  if (!isUserSample(sample)) return sample;
  return project?.sampleMeta?.[sample]?.name ?? "imported sample";
}

export type Project = {
  name: string;
  bpm: number;
  timeSignature: [number, number];
  key: { root: string; scale: string };
  lengthBars: number;
  cycle: { on: boolean; startBar: number; endBar: number };
  masterPan?: number;            // Main balance, -1 … 1 (default 0)
  masterDb?: number;             // Main fader, -60 … +6 (default 0)
  /** The imported samples the song uses, by id. Only written for samples a sample track uses. */
  sampleMeta?: Record<string, SampleMeta>;
  tracks: Track[];
  regions: Region[];
};

export const TRACK_COLORS = [
  "#3fa7d6", "#59c27a", "#e2a03f", "#d85f8a", "#9b7be0", "#45c4b0",
];

let _id = 0;
export function newId(prefix: string): string {
  _id += 1;
  return `${prefix}_${Date.now().toString(36)}_${_id}`;
}

export function emptyPattern(bars = 1, stepsPerBar = 16): Pattern {
  const steps = bars * stepsPerBar;
  return {
    steps, bars, notes: [], activeSteps: Array(steps).fill(false),
    stepParams: {}, stepRrandParams: {}, repeatGroups: [],
  };
}
