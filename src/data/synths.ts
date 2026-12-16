import { CATALOG, type CatalogSynth } from "./synthCatalog";
import { paramMeta, synthMeta, type ParamGroup } from "./synthMeta";

export const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

export type NoteName = (typeof NOTE_NAMES)[number];

export function noteToMidi(note: NoteName, octave: number): number {
  return (octave + 1) * 12 + NOTE_NAMES.indexOf(note);
}

export type SynthParam = {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  step: number;
  /** Shown up front in the Inspector, or under "More". */
  group: ParamGroup;
};

export type SynthDefinition = {
  name: string; // Sonic Pi name e.g. "prophet" — the synthdef is `sonic-pi-<name>`
  supersonicName: string; // e.g. "sonic-pi-prophet"
  label: string; // Display name e.g. "Prophet"
  doc: string; // One-line description
  category: string; // Group in the instrument picker
  params: SynthParam[]; // Every parameter the synthdef accepts, minus plumbing (see isHiddenParam)
};

/** Synthdef parameters a track never sets directly: the output bus, the note (set per note),
 *  and the slide/curve controls of other parameters. */
export function isHiddenParam(key: string): boolean {
  return key === "out_bus" || key === "note" || key === "env_curve" || /_slide(_shape|_curve)?$/.test(key);
}

function definition(c: CatalogSynth): SynthDefinition {
  const meta = synthMeta(c.name);
  const params = c.params
    .filter((p) => !isHiddenParam(p.key))
    .map((p) => ({ key: p.key, default: p.default, ...paramMeta(p.key, p.default) }));
  return { name: c.name, supersonicName: `sonic-pi-${c.name}`, label: meta.label, doc: meta.doc, category: meta.category, params };
}

/** Every bundled instrument synth (generated catalog + synthMeta), sorted by label. */
export const SYNTHS: SynthDefinition[] = CATALOG.map(definition).sort((a, b) => a.label.localeCompare(b.label));

/** The definition for a synth name, if it is a bundled instrument. */
export function findSynth(name: string): SynthDefinition | undefined {
  return SYNTHS.find((s) => s.name === name);
}
