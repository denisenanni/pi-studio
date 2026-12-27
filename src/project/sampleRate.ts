// The Inspector's Rate: the speed is shown positive, Reverse negates it, and the stored rate is signed
// (a negative rate plays backwards in Sonic Pi). Speed 1 forward is the default and is not stored.

export const RATE_MIN = 0.01;
export const RATE_MAX = 8;

/** The stored rate for a speed and a Reverse setting; undefined when it is the default (1 forward). */
export function rateValue(speed: number, reverse: boolean): number | undefined {
  // An empty or invalid entry is speed 1. Sonic Pi refuses a rate of 0, so the floor is RATE_MIN.
  const s = Number.isFinite(speed) ? Math.min(RATE_MAX, Math.max(RATE_MIN, speed)) : 1;
  if (s === 1 && !reverse) return undefined;
  return reverse ? -s : s;
}

/** What the Inspector shows for a stored rate. */
export function rateControl(rate: number | undefined): { speed: number; reverse: boolean } {
  if (rate === undefined) return { speed: 1, reverse: false };
  // Shown as the value a write would store (rateValue clamps the same way).
  const speed = Math.min(RATE_MAX, Math.max(RATE_MIN, Math.abs(rate)));
  return { speed, reverse: rate < 0 };
}

// Start and Finish: fractions of the sample (Sonic Pi's start: and finish:). The defaults 0 and 1 are not stored.
// Start is kept below Finish by at least WINDOW_GAP (both within 0 to 1).

export const WINDOW_GAP = 0.01;

/** The window a track plays, with the defaults filled in; shown as the values a write would store (0 to 1). */
export function windowOf(params: Record<string, number>): { start: number; finish: number } {
  return { start: clamp(params.start ?? 0, 0, 1), finish: clamp(params.finish ?? 1, 0, 1) };
}

/** A typed number: a decimal comma is a decimal point, and anything but a whole number is NaN ("25abc" is not 25). */
export function parseTyped(text: string): number {
  const t = text.trim().replace(",", ".");
  return t === "" ? Number.NaN : Number(t);
}

/** The params after an edit to Start or Finish (one of them). Defaults are removed from params. */
export function setWindow(params: Record<string, number>, edit: { start?: number; finish?: number }, gap = WINDOW_GAP): Record<string, number> {
  const cur = windowOf(params);
  let { start, finish } = cur;
  if (edit.start !== undefined && Number.isFinite(edit.start)) start = clamp(edit.start, 0, cur.finish - gap);
  if (edit.finish !== undefined && Number.isFinite(edit.finish)) finish = clamp(edit.finish, cur.start + gap, 1);
  const out = { ...params };
  if (start === 0) delete out.start; else out.start = start;
  if (finish === 1) delete out.finish; else out.finish = finish;
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// The envelope: attack, release and decay in beats (Sonic Pi converts them at the tempo). A value of 0 is the
// default and is not stored. Sustain is the level's hold time in beats; -1 (auto: the sample's length) is the default.

export type EnvelopeKey = "attack" | "release" | "decay" | "sustain";

/** The envelope with the defaults filled in; sustain is -1 when it is auto. */
export function envelopeOf(params: Record<string, number>): Record<EnvelopeKey, number> {
  return {
    attack: params.attack ?? 0,
    decay: params.decay ?? 0,
    sustain: params.sustain ?? -1,
    release: params.release ?? 0,
  };
}

/** The params after an edit to one envelope value. attack, release and decay ignore NaN. For sustain, NaN (an
 *  empty entry, as the panel sends it) and a negative value mean auto. */
export function setEnvelope(params: Record<string, number>, key: EnvelopeKey, value: number): Record<string, number> {
  const out = { ...params };
  if (key === "sustain") {
    if (!Number.isFinite(value) || value < 0) delete out.sustain;
    else out.sustain = value;
    return out;
  }
  if (!Number.isFinite(value)) return out;
  const v = Math.max(0, value);
  if (v === 0) delete out[key];
  else out[key] = v;
  return out;
}

// The filters: a MIDI note (Sonic Pi's lpf: and hpf:, which it limits to below 131 and below 119). Off is not
// stored; the engine never gets -1.

export const LPF_MAX = 130;
export const HPF_MAX = 118;

/** The filter's note, or undefined when it is off. */
export function filterOf(params: Record<string, number>, key: "lpf" | "hpf"): number | undefined {
  const v = params[key];
  return v !== undefined && v > 0 ? v : undefined;   // 0 and less are off, as sampleOptions treats them
}

/** The params after an edit to a filter. NaN (an empty box, or "off") and 0 or less are off. */
export function setFilter(params: Record<string, number>, key: "lpf" | "hpf", note: number): Record<string, number> {
  const out = { ...params };
  if (Number.isNaN(note) || note <= 0) {
    delete out[key];
    return out;
  }
  out[key] = Math.min(key === "lpf" ? LPF_MAX : HPF_MAX, Math.max(1, note));
  return out;
}

// Pitch in semitones: the track's (params.rpitch) and a hit's offset (stepParams[step].rpitch). The engine and the
// export use their sum (sampleOptions); 0 is not stored.

export const PITCH_MAX = 48;
/** Pixels of drag per semitone on the pitch strip. */
export const PITCH_PX = 6;

/** The params after a pitch edit; 0 removes the key; NaN leaves it as it was. */
export function setPitch(params: Record<string, number>, semitones: number): Record<string, number> {
  const out = { ...params };
  if (Number.isNaN(semitones)) return out;
  const v = Math.min(PITCH_MAX, Math.max(-PITCH_MAX, semitones));
  if (v === 0) delete out.rpitch;
  else out.rpitch = v;
  return out;
}

/** The semitones for a drag of `dy` pixels (down is positive) from `start`: up is higher. Rounds half a semitone
 *  away from the start either way, so a 3 px drag up and one down are the same size. */
export function dragPitch(start: number, dy: number): number {
  const up = -dy / PITCH_PX;
  return start + Math.sign(up) * Math.round(Math.abs(up));
}
