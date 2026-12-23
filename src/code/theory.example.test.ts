// The theory example (docs/examples/theory.rb, and its song docs/examples/theory.pistudio): the program
// uses every theory function and play option of this milestone, and it expands with no errors. The notes
// are compared with Sonic Pi's log in a later test (after the user has run the .rb once).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProject } from "../project/projectFile";
import { clearExpansionCache, expandRegion } from "./expand";
import { STREAM_LENGTH } from "./random";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const song = parseProject(read("../../docs/examples/theory.pistudio"));
const region = song.regions[0];
const rb = read("../../docs/examples/theory.rb");
const TABLE = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007);

describe("docs/examples/theory", () => {
  it("the song holds the program as a code region of four one-bar passes, seed 2026", () => {
    expect(region.code?.seed).toBe(2026);
    expect(region.code?.source).toBe(region.code?.valid);
    expect(region.pattern.bars * song.timeSignature[0]).toBe(4);
    expect(region.lengthBars).toBe(4);
  });

  it("expands to notes with no errors, every pass lasting exactly one bar", () => {
    clearExpansionCache();
    const exp = expandRegion({
      valid: region.code!.valid, seed: region.code!.seed, passBeats: 4, regionBeats: 16, synth: "prophet", table: TABLE,
    });
    expect(exp.status).toBe("ok");
    expect(exp.passErrors).toEqual([]);
    expect(exp.error).toBeNull();
    expect(exp.events.length).toBeGreaterThan(0);
    expect(exp.events.every((e) => e.beat >= 0 && e.beat < 16)).toBe(true);
  });

  it("no variable takes a Sonic Pi function's name: the preparser refuses `line = ...` (Runtime Error seen in Sonic Pi 4.6.0)", () => {
    expect(rb).not.toMatch(/^\s*(line|now|high|inv)\s*=/m);
    expect(region.code!.source).not.toMatch(/^\s*(line|now|high|inv)\s*=/m);
  });

  it("the .rb program holds the same code, as each pass, line for line", () => {
    const body = region.code!.source.split("\n");
    const lines = rb.split("\n");
    const start = lines.indexOf("4.times do") + 1;
    const end = lines.indexOf("end", start);
    expect(end).toBeGreaterThan(start);   // the loop's own end, the first one at the left margin after it
    expect(lines.slice(start, end).map((l) => l.replace(/^  /, ""))).toEqual(body);
    expect(rb).toMatch(/use_random_seed 2026/);
    expect(rb).toMatch(/use_bpm 120/);
  });
});
