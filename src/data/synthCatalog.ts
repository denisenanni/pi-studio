// Which bundled synthdefs are instruments a track can play, and their parameters as the synthdef
// files declare them (generated into synthCatalog.json by synthCatalog.test.ts — regenerate with
// UPDATE_CATALOG=1 npm test after the engine changes). Labels, ranges and docs: synthMeta.ts.

import catalog from "./synthCatalog.json";
import type { SynthDefParam } from "./scsyndef";

export type CatalogSynth = { name: string; params: SynthDefParam[] };

/** Not instruments: effects, drum machine voices (a later kit feature), and the app's own
 *  plumbing (mixer, level monitor, recorder, sample players, live input, scope). */
const NOT_INSTRUMENTS = /^(fx_|sc808_)|^(amp_stereo_monitor|basic_mixer|mixer|recorder|basic_mono_player|basic_stereo_player|mono_player|stereo_player|scope|server-info|sound_in|sound_in_stereo|live_audio.*)$/;

/** The synth name (`sonic-pi-<name>.scsyndef` → `<name>`) if that file is an instrument. */
export function instrumentName(fileName: string): string | null {
  const m = /^sonic-pi-(.+)\.scsyndef$/.exec(fileName);
  if (!m || NOT_INSTRUMENTS.test(m[1])) return null;
  return m[1];
}

export const CATALOG: CatalogSynth[] = catalog as CatalogSynth[];
