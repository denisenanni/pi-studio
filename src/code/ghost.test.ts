import { beforeEach, describe, expect, it } from "vitest";
import { STREAM_LENGTH } from "./random";
import { clearExpansionCache } from "./expand";
import { ghostOf, STARTER_CODE } from "./ghost";
import { notePattern, region, synthTrack } from "../test/builders";
import type { Region, Track } from "../project/types";

const TABLE = (() => {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
})();

const track: Track = synthTrack("lead");
const codeRegion = (source: string, over: Partial<Region> = {}): Region => ({
  ...region("c", "lead", 0, 1, notePattern(1, [])), code: { source, valid: source, seed: 1 }, ...over,
});

beforeEach(() => clearExpansionCache());

describe("ghost notes: what a code region plays", () => {
  it("a loop of 'play 60, sleep 1' in one bar shows four notes, one per beat (a pass runs the code once)", () => {
    const e = ghostOf(codeRegion("4.times do\n  play 60\n  sleep 1\nend"), track, 4, TABLE)!;
    expect(e.events.map((n) => [n.beat, n.note])).toEqual([[0, 60], [1, 60], [2, 60], [3, 60]]);
    expect(e.status).toBe("ok");
  });

  it("a region with no valid code shows no notes", () => {
    const e = ghostOf(codeRegion("play 6 +", { code: { source: "play 6 +", valid: null, seed: 1 } }), track, 4, TABLE)!;
    expect(e.events).toEqual([]);
    expect(e.status).toBe("silent");
  });

  it("an ordinary region has no ghost", () => {
    expect(ghostOf(region("r", "lead", 0, 1, notePattern(1, [])), track, 4, TABLE)).toBeNull();
  });

  it("the starter code plays four notes in the first bar", () => {
    const e = ghostOf(codeRegion(STARTER_CODE), track, 4, TABLE)!;
    expect(e.events.map((n) => n.note)).toEqual([60, 64, 67, 72]);
  });

  it("a runtime error in a pass is reported, not hidden", () => {
    const e = ghostOf(codeRegion("play 60\nx = 1 / 0"), track, 4, TABLE)!;
    expect(e.passErrors.length + (e.error ? 1 : 0)).toBeGreaterThan(0);
  });
});
