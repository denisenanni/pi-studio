// Sonic Pi's random stream, ported from its server (`ruby/core.rb`, module SPRand; MIT licence,
// Copyright Samuel Aaron and contributors).
//
// Sonic Pi does not draw random numbers from a generator. It reads a fixed table of 441,000 values
// (`etc/buffers/rand-stream.wav`) at `(seed + idx + 1) mod 441000`, where `idx` counts the draws
// made so far in the thread. The same seed and the same draw order give the same numbers, so a
// pass can be regenerated exactly for playback, bounce and the test oracle.
//
// The table itself is not in this module: its licence is not yet settled (see TODO.md, Code
// regions), so it is passed in by the caller.

export const STREAM_LENGTH = 441000;

/** Thrown by a draw while the table is not loaded. Nothing is drawn or substituted in its place. */
export class RandomTableMissing extends Error {
  constructor() {
    super("needs the random table, which is still loading");
    this.name = "RandomTableMissing";
  }
}

export class SpRandom {
  private idx = 0;

  /** `table` is null while the table loads: every draw then throws RandomTableMissing, before any state changes. */
  constructor(private readonly table: ArrayLike<number> | null, private seed = 0) {
    if (table !== null && table.length !== STREAM_LENGTH) {
      throw new Error(`random table must have ${STREAM_LENGTH} values, got ${table.length}`);
    }
  }

  private loaded(): ArrayLike<number> {
    if (this.table === null) throw new RandomTableMissing();
    return this.table;
  }

  /** Start a stream: `use_random_seed seed` (and the draw counter `idx`, 0 by default). */
  setSeed(seed: number, idx = 0): void {
    this.seed = seed;
    this.idx = idx;
  }

  /** `rand_peek`: the value for `idx` (default: the next draw) scaled by `max`. Does not advance. */
  peek(max = 1, idx = this.idx, seed = this.seed): number {
    const table = this.loaded();
    const i = (((seed + idx + 1) % STREAM_LENGTH) + STREAM_LENGTH) % STREAM_LENGTH;
    return table[i] * max;
  }

  /** `rand!`: a draw in [0, max). Each call advances the stream by one. */
  rand(max = 1): number {
    this.loaded();
    const at = this.idx;
    this.idx += 1;
    return this.peek(max, at);
  }

  /** `rand_i!`: a whole number in [0, max) (floor of `rand!`). */
  randI(max: number): number {
    return Math.trunc(this.rand(max));
  }

  /** `rrand`: a float between min and max (order does not matter). */
  rrand(min: number, max: number): number {
    if (min === max) return min;
    const range = Math.abs(min - max);
    return this.rand(range) + Math.min(min, max);
  }

  /** `rrand_i`: a whole number from min to max, both included (order does not matter). */
  rrandI(min: number, max: number): number {
    if (min === max) return min;
    const range = Math.trunc(Math.abs(min - max));
    return this.randI(range + 1) + Math.min(min, max);
  }

  /** `list.choose`: one element, picked with `rand_i!`. */
  choose<T>(list: readonly T[]): T {
    return list[this.randI(list.length)];
  }
}
