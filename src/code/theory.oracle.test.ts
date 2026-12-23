// Differential test: theory.ts against Sonic Pi 4.6.0's own theory code.
// src/code/oracle/theory-oracle.json is produced by scripts/oracle/theory_oracle.rb, which evaluates the
// same code strings with Sonic Pi's lang modules: every scale and chord in its tables, degrees, chord
// degrees and inversions. "error" means Sonic Pi raised, and the interpreter must refuse too.
import { describe, expect, it } from "vitest";
import oracle from "./oracle/theory-oracle.json";
import { evaluate } from "./interp";
import { CHORD, SCALE } from "./theoryTables";

const cases = oracle.cases as [code: string, result: unknown][];

function ours(code: string): unknown {
  try {
    return evaluate(code);
  } catch (e) {
    // Only the interpreter's own refusals: a crash (TypeError and the like) must fail the test.
    if (e instanceof Error && (e.name === "EvalError" || e.name === "CodeError")) return "error";
    throw e;
  }
}

describe("theory functions against Sonic Pi (Ruby oracle)", () => {
  it("covers every scale and chord in the tables", () => {
    const code = cases.map(([c]) => c).join("\n");
    for (const s of Object.keys(SCALE)) expect(code).toContain(`scale(:c4, :${s})`);
    const names = cases.filter(([c]) => /^chord\(:c, ("[^"]*"|:\w+)\)$/.test(c));
    expect(names).toHaveLength(Object.keys(CHORD).length + 1);   // every name, and :nothing
  });

  it(`all ${cases.length} cases give Sonic Pi's values, or an error where it raises`, () => {
    const wrong = cases.filter(([code, want]) => JSON.stringify(ours(code)) !== JSON.stringify(want))
      .map(([code, want]) => `${code}: ${JSON.stringify(ours(code))}, Sonic Pi ${JSON.stringify(want)}`);
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(wrong).toHaveLength(0);
  });
});
