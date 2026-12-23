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
