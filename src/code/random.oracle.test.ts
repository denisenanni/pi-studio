// Differential test: SpRandom (random.ts) against Sonic Pi 4.6.0's own random code.
// src/code/oracle/random-oracle.json is produced by scripts/oracle/random_oracle.rb, which runs
// Sonic Pi's SPRand (server/ruby/core.rb:228-236, rand_peek) and its lang-level rrand, rrand_i,
// choose and use_random_seed (lib/sonicpi/lang/core.rb:3117-3136, 3159-3166, 3413-3420) on the same
// steps. Both sides use the same synthetic table (value i = i / 441000), so the test needs no
// Sonic Pi data and no Ruby: rerun the script to regenerate the fixture.
import { describe, expect, it } from "vitest";
import oracle from "./oracle/random-oracle.json";
import { SpRandom, STREAM_LENGTH } from "./random";

type Case = { seed: number; steps: (string | number | number[])[][]; results: (number | number[] | null)[] };

function table(): Float64Array {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = i / STREAM_LENGTH;
  return t;
}

// Replays one case on SpRandom, step by step, with the same operations the script ran.
function replay(c: Case): (number | number[] | null)[] {
  const r = new SpRandom(table(), 0);
  return c.steps.map(([op, ...a]) => {
    switch (op) {
      case "seed": r.setSeed(a[0] as number, 0); return null;
      case "rand": return r.rand(a[0] as number);
      case "randI": return r.randI(a[0] as number);
      case "rrand": return r.rrand(a[0] as number, a[1] as number);
      case "rrandI": return r.rrandI(a[0] as number, a[1] as number);
      case "choose": return r.choose(a[0] as number[]);
      default: throw new Error(`unknown op ${String(op)}`);
    }
  });
}

describe("SpRandom against Sonic Pi's random code (Ruby oracle)", () => {
  for (const c of oracle.cases as Case[]) {
    it(`seed ${c.seed}: all ${c.results.length} steps give Sonic Pi's numbers`, () => {
      expect(replay(c)).toEqual(c.results);
    });
  }
});
