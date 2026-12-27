// Sample tracks' Sonic Pi options: which player Sonic Pi 4.6.0 uses for a `sample` call, and the values
// the engine and the .rb export both use. One source for playback, bounce, preview and export.

import samplerArgs from "./fixtures/sampler-args.json";
import type { Pattern, Project, Track } from "./types";
import { stretchBeats, stretchEnabled } from "./stretch";
import { PITCH_MAX } from "./sampleRate";


/** The players PiStudio bundles (src-tauri/resources/engine/synthdefs). */
export type SamplerSynth = "basic_mono_player" | "basic_stereo_player" | "mono_player" | "stereo_player";

const SIMPLE = new Set<string>(samplerArgs.simple);

/** Sonic Pi's choice (lang/sound.rb:3462–3478): the basic player when every option is on the simple list
 *  (sound.rb:75), otherwise the complex player; mono or stereo by the sample's channel count. */
export function chooseSampler(keys: Iterable<string>, channels: number): SamplerSynth {
  let complex = false;
  for (const k of keys) if (!SIMPLE.has(k)) complex = true;
  const mono = channels === 1;
  if (complex) return mono ? "mono_player" : "stereo_player";
  return mono ? "basic_mono_player" : "basic_stereo_player";
}

/** Defaults left out of the message and the export. The basic players' compiled defaults (read in
 *  sampleControls.test.ts) match these for attack, decay, sustain, release and rate. Start and finish are
 *  MonoPlayer's (synthinfo.rb:5048). lpf and hpf: a value of 0 or less is off and is never sent, so the
 *  compiled basic default (0) and Sonic Pi's Ruby default (-1) both mean off. */
export const SAMPLE_DEFAULTS: Record<string, number> = {
  rate: 1, start: 0, finish: 1, attack: 0, decay: 0, sustain: -1, release: 0, rpitch: 0, amp: 1,
};

/** Options the engine supplies itself; never part of a `sample` call. */
const SKIP = ["buf", "out_bus"];

/** The options a `sample` call carries, as the .rb export writes them: non-default values only. The track's
 *  params, then the hit's own; rpitch is the track's pitch plus the hit's offset; beat_stretch when the track
 *  stretches to the pattern. Random ranges are not in here (the caller adds them). */
export function sampleOptions(t: Track, p: Pattern | undefined, hit: Record<string, number>, project: Project): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, v: number | undefined) => {
    if (v === undefined || SKIP.includes(k)) return;
    // A default or an off filter is not sent; it also removes a value the track set, so the hit's own wins.
    if (((k === "lpf" || k === "hpf") && v <= 0) || SAMPLE_DEFAULTS[k] === v) { delete out[k]; return; }
    out[k] = v;
  };
  for (const [k, v] of Object.entries(t.params)) if (k !== "rpitch") add(k, v);
  for (const [k, v] of Object.entries(hit)) if (k !== "rpitch") add(k, v);
  // The track's and the hit's pitch add, within the pitch range (PITCH_MAX either way).
  add("rpitch", Math.min(PITCH_MAX, Math.max(-PITCH_MAX, (t.params.rpitch ?? 0) + (hit.rpitch ?? 0))));
  if (p && stretchEnabled(t)) out.beat_stretch = stretchBeats(p, project);
  return out;
}

/** The values the engine sends, from the options above: Sonic Pi's own normalisation
 *  (lang/sound.rb:3721–3754). beat_stretch sets the rate from the sample's length and the tempo; rpitch
 *  multiplies the rate by 2^(rpitch/12). Envelope times stay in beats here; the .rb export converts them to
 *  seconds at the song tempo. */
export function sendValues(raw: Record<string, number>, durSec: number, bpm: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) if (k !== "rate" && k !== "beat_stretch" && k !== "rpitch") out[k] = v;
  const rate = (raw.rate ?? 1) * rateFactor(raw, durSec, bpm);
  if (rate !== 1) out.rate = rate;
  return out;
}

/** What Sonic Pi multiplies the rate by after the user's rate: the loop stretch and the pitch shift. */
export function rateFactor(raw: Record<string, number>, durSec: number, bpm: number): number {
  let f = 1;
  if (raw.beat_stretch !== undefined) f *= (1 / raw.beat_stretch) * (bpm / (60 / durSec));
  if (raw.rpitch !== undefined) f *= 2 ** (raw.rpitch / 12);
  return f;
}

export type SampleFacts = { frames: number; sample_rate: number; channels: number };

/** Everything a hit sends: the player Sonic Pi would choose for the same call (random-range keys count as
 *  options too), and the values. Playback and bounce use this; the preview too. */
export function sampleSend(t: Track, p: Pattern | undefined, hit: Record<string, number>, project: Project, s: SampleFacts,
  randomKeys: string[] = []): { synthdef: string; params: Record<string, number>; rateFactor?: number } {
  const raw = sampleOptions(t, p, hit, project);
  const synthdef = `sonic-pi-${chooseSampler([...Object.keys(raw), ...randomKeys], s.channels)}`;
  const dur = s.frames / s.sample_rate;
  // A random rate is drawn by the engine, so the stretch and pitch factor multiplies the draw, not the fixed rate.
  if (randomKeys.includes("rate")) {
    const { rate: _drawn, beat_stretch: _stretch, rpitch: _pitch, ...rest } = raw;
    // A reversed track keeps its direction: the sign goes on the draw too.
    const sign = (raw.rate ?? 1) < 0 ? -1 : 1;
    const f = sign * rateFactor(raw, dur, project.bpm);
    return { synthdef, params: sendValues(rest, dur, project.bpm), ...(f !== 1 ? { rateFactor: f } : {}) };
  }
  return { synthdef, params: sendValues(raw, dur, project.bpm) };
}
