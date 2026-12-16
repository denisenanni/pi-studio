// Hand-kept presentation for the generated synth catalog (synthCatalog.json): labels, one-line
// docs, categories, parameter ranges and which parameters the Inspector shows up front.
// The parameters themselves and their defaults come from the synthdefs — never from here.

export type ParamGroup = "main" | "more";
export type ParamMeta = { label: string; min: number; max: number; step: number; group: ParamGroup };

/** Shown first in the Inspector, in this order; everything else goes under "More". */
export const MAIN_PARAMS = ["amp", "pan", "attack", "decay", "sustain", "release", "cutoff", "res"];

const P = (label: string, min: number, max: number, step: number, group: ParamGroup = "more"): ParamMeta => ({ label, min, max, step, group });

/** Known parameter keys (Sonic Pi's conventions, in beats for times). */
const PARAMS: Record<string, ParamMeta> = {
  amp: P("Amp", 0, 2, 0.01, "main"),
  pan: P("Pan", -1, 1, 0.01, "main"),
  attack: P("Attack", 0, 4, 0.01, "main"),
  decay: P("Decay", 0, 4, 0.01, "main"),
  sustain: P("Sustain", 0, 8, 0.01, "main"),
  release: P("Release", 0, 8, 0.01, "main"),
  cutoff: P("Cutoff", 0, 130, 1, "main"),
  res: P("Resonance", 0, 0.99, 0.01, "main"),
  attack_level: P("Attack level", 0, 2, 0.01),
  decay_level: P("Decay level", -1, 2, 0.01), // -1 = same as sustain level (Sonic Pi)
  sustain_level: P("Sustain level", 0, 2, 0.01),
  pulse_width: P("Pulse width", 0, 1, 0.01),
  detune: P("Detune", 0, 12, 0.01),
  dpulse_width: P("2nd pulse width", 0, 1, 0.01),
  wave: P("Wave", 0, 2, 1),
  mod_phase: P("Mod phase", 0, 4, 0.01),
  mod_range: P("Mod range", 0, 24, 0.1),
  mod_pulse_width: P("Mod pulse width", 0, 1, 0.01),
  mod_phase_offset: P("Mod phase offset", 0, 1, 0.01),
  mod_wave: P("Mod wave", 0, 3, 1),
  mod_invert_wave: P("Invert mod wave", 0, 1, 1),
  divisor: P("FM divisor", 0, 16, 0.01),
  depth: P("FM depth", 0, 20, 0.01),
  phase: P("Phase", 0, 4, 0.01),
  phase_offset: P("Phase offset", 0, 1, 0.01),
  invert_wave: P("Invert wave", 0, 1, 1),
  noise: P("Noise", 0, 1, 0.01),
  vibrato_rate: P("Vibrato rate", 0, 20, 0.1),
  vibrato_depth: P("Vibrato depth", 0, 5, 0.01),
  vibrato_delay: P("Vibrato delay", 0, 4, 0.01),
  vibrato_onset: P("Vibrato onset", 0, 4, 0.01),
  coef: P("Coef", -1, 1, 0.01),
  vel: P("Velocity", 0, 1, 0.01),
  hard: P("Hardness", 0, 1, 0.01),
  stereo_width: P("Stereo width", 0, 1, 0.01),
  clickiness: P("Clickiness", 0, 1, 0.01),
};

/** A label from the key, e.g. "bass_rel" → "Bass rel". */
const keyLabel = (key: string) => (key.charAt(0).toUpperCase() + key.slice(1)).replace(/_/g, " ");

/** How the Inspector shows `key`, given the synthdef's default for it. */
export function paramMeta(key: string, def: number): ParamMeta {
  const known = PARAMS[key];
  if (known) return { ...known, min: Math.min(known.min, def), max: Math.max(known.max, def) };
  // Unknown key: a range around its default, so the default always fits.
  const max = def > 0 ? Math.max(1, def * 4) : 1;
  return P(keyLabel(key), Math.min(0, def), max, Number.isInteger(def) && def >= 2 ? 1 : 0.01);
}

export type SynthMeta = { label: string; doc: string; category: string };

const C = { basic: "Basic waves", detuned: "Detuned & stacked", mod: "Modulated", keys: "Keys & bells", bass: "Bass", lead: "Leads & pads", noise: "Noise", perc: "Percussive" };

export const SYNTH_META: Record<string, SynthMeta> = {
  beep: { label: "Beep", doc: "Pure sine wave tone.", category: C.basic },
  saw: { label: "Saw", doc: "Classic sawtooth wave.", category: C.basic },
  square: { label: "Square", doc: "Classic square wave.", category: C.basic },
  tri: { label: "Tri", doc: "Classic triangle wave.", category: C.basic },
  pulse: { label: "Pulse", doc: "Pulse wave with variable width.", category: C.basic },
  subpulse: { label: "Subpulse", doc: "Pulse wave with sub oscillator.", category: C.basic },
  dsaw: { label: "DSaw", doc: "Detuned sawtooth synth.", category: C.detuned },
  dtri: { label: "DTri", doc: "Detuned triangle wave synth.", category: C.detuned },
  dpulse: { label: "DPulse", doc: "Detuned pulse wave synth.", category: C.detuned },
  supersaw: { label: "Supersaw", doc: "Multiple detuned sawtooth waves.", category: C.detuned },
  tech_saws: { label: "Tech Saws", doc: "Stacked sawtooth techno synth.", category: C.detuned },
  mod_saw: { label: "Mod Saw", doc: "Sawtooth wave with modulation.", category: C.mod },
  mod_dsaw: { label: "Mod DSaw", doc: "Detuned saw with modulation.", category: C.mod },
  mod_sine: { label: "Mod Sine", doc: "Sine wave with modulation.", category: C.mod },
  mod_tri: { label: "Mod Tri", doc: "Triangle wave with modulation.", category: C.mod },
  mod_pulse: { label: "Mod Pulse", doc: "Pulse wave with modulation.", category: C.mod },
  mod_fm: { label: "Mod FM", doc: "FM synthesis with modulation.", category: C.mod },
  fm: { label: "FM", doc: "Classic FM synthesis.", category: C.mod },
  zawa: { label: "Zawa", doc: "Modulated sawtooth with wobble.", category: C.mod },
  piano: { label: "Piano", doc: "Sampled-style acoustic piano.", category: C.keys },
  rhodey: { label: "Rhodey", doc: "Rhodes electric piano.", category: C.keys },
  organ_tonewheel: { label: "Organ Tonewheel", doc: "Hammond-style tonewheel organ.", category: C.keys },
  kalimba: { label: "Kalimba", doc: "Thumb piano with a soft, woody attack.", category: C.keys },
  pluck: { label: "Pluck", doc: "Karplus-Strong plucked string.", category: C.keys },
  pretty_bell: { label: "Pretty Bell", doc: "Delicate bell tone.", category: C.keys },
  dull_bell: { label: "Dull Bell", doc: "Muted, low bell tone.", category: C.keys },
  bass_foundation: { label: "Bass Foundation", doc: "Deep sub-bass synth.", category: C.bass },
  bass_highend: { label: "Bass Highend", doc: "Gritty upper layer for a bass, to pair with Bass Foundation.", category: C.bass },
  tb303: { label: "TB-303", doc: "Roland TB-303 acid bass emulation.", category: C.bass },
  chipbass: { label: "Chip Bass", doc: "8-bit chiptune bass.", category: C.bass },
  chiplead: { label: "Chip Lead", doc: "8-bit chiptune lead.", category: C.lead },
  prophet: { label: "Prophet", doc: "Sequential Prophet-style subtractive synth.", category: C.lead },
  blade: { label: "Blade", doc: "Blade-like synth with resonant filter.", category: C.lead },
  hoover: { label: "Hoover", doc: "Classic rave hoover sound.", category: C.lead },
  growl: { label: "Growl", doc: "Deep, growling saw lead.", category: C.lead },
  rodeo: { label: "Rodeo", doc: "Bright, twangy synth.", category: C.lead },
  winwood_lead: { label: "Winwood Lead", doc: "Classic 80s analogue lead.", category: C.lead },
  hollow: { label: "Hollow", doc: "Hollow, breathy pad synth.", category: C.lead },
  dark_ambience: { label: "Dark Ambience", doc: "Dark, atmospheric pad.", category: C.lead },
  noise: { label: "Noise", doc: "White noise generator.", category: C.noise },
  bnoise: { label: "BNoise", doc: "Brown noise generator.", category: C.noise },
  pnoise: { label: "PNoise", doc: "Pink noise generator.", category: C.noise },
  gnoise: { label: "GNoise", doc: "Grey noise generator.", category: C.noise },
  cnoise: { label: "CNoise", doc: "Clip noise generator.", category: C.noise },
  chipnoise: { label: "Chip Noise", doc: "8-bit chiptune noise.", category: C.noise },
  gabberkick: { label: "Gabber Kick", doc: "Hard gabber kick drum synth.", category: C.perc },
};

/** Presentation for a synth; unknown names get a readable fallback. */
export function synthMeta(name: string): SynthMeta {
  return SYNTH_META[name] ?? { label: keyLabel(name), doc: "Sonic Pi synth.", category: "Other" };
}
