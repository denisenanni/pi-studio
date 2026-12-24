// The Sonic Pi 4.6.0 log of docs/examples/sample-controls.rb, compared with the expected values table.
// Sonic Pi logs the values after its own normalising, and it does not scale sample envelope times by tempo:
// attack, decay, release and sustain are seconds in the log. So the expected envelope here is beats × 60 / bpm,
// and the log is compared as printed (rates at the log's four decimals).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROOF_CASES, PROOF_SAMPLES, proofTrackId } from "./sampleProof";

const LOG = "src/project/fixtures/sample-proof.run2.txt";
const TABLE = JSON.parse(readFileSync("src/project/fixtures/sample-proof.expected.json", "utf8")) as
  { track: string; params: Record<string, number> }[];
const BPM = 120;
const ENVELOPE = ["attack", "decay", "release", "sustain"];
/** Echoes of the call's own inputs that Sonic Pi keeps in its log (they are not normalised values). */
const ECHO = ["rpitch", "beat_stretch"];

type Entry = { time: number; sample: string; opts: Record<string, number> };

function parseLog(text: string): Entry[] {
  const re = /\{run: 1, time: ([\d.]+)\}\s*└─ sample "[^"]*",\s*"([^"]+)\.flac", \{([^}]*)\}/g;
  const out: Entry[] = [];
  for (const m of text.matchAll(re)) {
    const opts: Record<string, number> = {};
    for (const pair of m[3].split(", ")) {
      const [k, v] = pair.split(": ");
      opts[k] = Number(v);
    }
    out.push({ time: Number(m[1]), sample: m[2], opts });
  }
  return out;
}

const entries = parseLog(readFileSync(LOG, "utf8"));

describe("the Sonic Pi log of the proof", () => {
  it("has all 24 calls, in order: a mono and a stereo sample for each case", () => {
    expect(entries).toHaveLength(PROOF_CASES.length * PROOF_SAMPLES.length);
  });

  it.each(entries.map((e, i) => [i, e] as const))("call %i at %s s matches the table", (_i, e) => {
    const block = Math.round(e.time / 2);
    const c = PROOF_CASES[Math.floor(block / 2)];
    const s = PROOF_SAMPLES[block % 2];
    expect(e.sample).toBe(s.name);
    const expected = TABLE.find((t) => t.track === proofTrackId(c, s))!.params;
    const keys = Object.keys(e.opts).filter((k) => !ECHO.includes(k)).sort();
    expect(keys, `${c.label} on ${s.name}: the options Sonic Pi printed`).toEqual(Object.keys(expected).sort());
    for (const k of keys) {
      const want = ENVELOPE.includes(k) ? expected[k] * 60 / BPM : expected[k];
      if (k === "rate") expect(e.opts[k], `${c.label} on ${s.name}: rate`).toBeCloseTo(want, 4);
      else expect(e.opts[k], `${c.label} on ${s.name}: ${k}`).toBe(want);
    }
  });
});
