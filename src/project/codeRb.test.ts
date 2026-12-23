import { describe, expect, it } from "vitest";
import { STREAM_LENGTH } from "../code/random";
import { codeRbForSong, codeRegionRb } from "./codeRb";
import type { TableState } from "../code/randomTable";
import { notePattern, project, region, synthTrack } from "../test/builders";
import type { Region, Track } from "./types";

// Synthetic table, not Sonic Pi's (the real one is never in the repo).
const TABLE = (() => {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
})();
const READY: TableState = { status: "ready", table: TABLE };

const track: Track = synthTrack("lead", { synth: "prophet" });
const codeRegion = (source: string, over: Partial<Region> = {}, valid: string | null = source): Region => ({
  id: "c", trackId: "lead", name: "Lead", startBar: 0, lengthBars: 1, pattern: notePattern(1, []),
  code: { source, valid, seed: 42 }, ...over,
});
const proj = (r: Region) => project([track], [r]);
const run = (r: Region, table: TableState = READY) => codeRegionRb(r, track, proj(r), table);

describe("codeRegionRb: the lines of a region", () => {
  it("a one-bar region: the seed, the code, then a sleep to the end of the pass", () => {
    const res = run(codeRegion("play 60\nsleep 1"));
    expect(res.refusals).toEqual([]);
    expect(res.lines).toEqual(["use_random_seed 42", "play 60", "sleep 1", "sleep 3"]);
  });

  it("a four-bar region with equal passes: one loop of the code, padded in each pass", () => {
    const res = run(codeRegion("play 60\nsleep 1", { lengthBars: 4 }));
    expect(res.lines).toEqual(["use_random_seed 42", "4.times do", "  play 60", "  sleep 1", "  sleep 3", "end"]);
  });

  it("a pass that ends exactly with its code needs no padding sleep", () => {
    const res = run(codeRegion("play 60\nsleep 4"));
    expect(res.lines).toEqual(["use_random_seed 42", "play 60", "sleep 4"]);
  });

  it("passes that differ in length are written out one by one, each with its own pad", () => {
    // rrand_i(1, 2) sleeps one or two beats; the pad makes every pass four beats.
    const res = run(codeRegion("sleep rrand_i(1, 2)\nplay 60", { lengthBars: 3 }));
    expect(res.refusals).toEqual([]);
    expect(res.lines.filter((l) => l.startsWith("# pass"))).toEqual(["# pass 1", "# pass 2", "# pass 3"]);
    expect(res.lines.some((l) => l.includes("times do"))).toBe(false);
    const pads = res.lines.filter((l) => /^sleep [0-9.]+$/.test(l) && !l.startsWith("sleep rrand"));
    expect(pads.length).toBeGreaterThan(0);
  });

  it("the random seed of the region is written once, for the whole thread", () => {
    const res = run(codeRegion("play rrand_i(60, 72)\nsleep 1", { lengthBars: 2 }));
    expect(res.lines.filter((l) => l.startsWith("use_random_seed"))).toEqual(["use_random_seed 42"]);
  });
});

describe("codeRegionRb: refusals name the reason", () => {
  it("code that does not parse is refused with its line and column", () => {
    const res = run(codeRegion("play 6 +", {}, "play 60"));
    expect(res.lines).toEqual([]);
    expect(res.refusals.join("\n")).toMatch(/does not parse: 1:/);
  });

  it("saved code that no longer parses is reported once", () => {
    expect(run(codeRegion("play :c#4")).refusals).toEqual([expect.stringMatching(/does not parse: .*write :cs4/)]);
  });

  it("code that has never been valid is refused", () => {
    expect(run(codeRegion("play +", {}, null)).refusals).toContain("the code has never been valid");
  });

  it("the right half of a split is refused", () => {
    const r = codeRegion("play 60\nsleep 1", { code: { source: "play 60\nsleep 1", valid: "play 60\nsleep 1", seed: 42, offsetBars: 1 } });
    expect(run(r).refusals.join("\n")).toMatch(/right half of a split/);
  });

  it("a pattern that does not fill the region in whole passes is refused", () => {
    const r = codeRegion("play 60\nsleep 1", { lengthBars: 3, pattern: notePattern(2, []) });
    expect(run(r).refusals.join("\n")).toMatch(/whole passes/);
  });

  it("code that draws numbers is refused while the random table is still loading", () => {
    expect(run(codeRegion("play rrand_i(60, 72)"), { status: "loading" }).refusals.join("\n")).toMatch(/not loaded yet/);
    expect(run(codeRegion("play rrand_i(60, 72)"), { status: "idle" }).refusals.join("\n")).toMatch(/not loaded yet/);
  });

  it("code that draws numbers is refused when the random table failed to load, and says why", () => {
    const res = run(codeRegion("play rrand_i(60, 72)"), { status: "error", message: "no table file" });
    expect(res.refusals.join("\n")).toMatch(/did not load: no table file/);
  });

  it("code that draws nothing is not held up by the table", () => {
    expect(run(codeRegion("play 60\nsleep 1"), { status: "idle" }).refusals).toEqual([]);
  });

  it("an overrun (the code is longer than the pass) is refused", () => {
    expect(run(codeRegion("sleep 5")).refusals.join("\n")).toMatch(/code lasts 5 beats, pass is 4 beats/);
  });

  it("a runtime error in a pass is refused, with the pass number", () => {
    const res = run(codeRegion("play 60\nx = 1 / 0", { lengthBars: 2 }));
    expect(res.refusals.join("\n")).toMatch(/pass 1: /);
  });

  it("a call that is not played yet (sample) is refused", () => {
    expect(run(codeRegion("sample :bd_haus\nsleep 4")).refusals.length).toBeGreaterThan(0);
  });
});

describe("codeRegionRb: the warning for notes that hold past the region end", () => {
  it("a note whose attack + decay + sustain runs past the region end is warned about, and still written", () => {
    // The note starts at beat 2 and holds 3 beats: 5 beats, a bar holds 4.
    const res = run(codeRegion("sleep 2\nplay 60, sustain: 3\nsleep 2"));
    expect(res.refusals).toEqual([]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/from bar 1/);
    expect(res.lines).toContain("play 60, sustain: 3");
  });

  it("a note that ends inside the region is not warned about", () => {
    expect(run(codeRegion("play 60, sustain: 1\nsleep 4")).warnings).toEqual([]);
  });
});

describe("codeRegionRb: bars and the song's budget", () => {
  it("the warning names the song bar, which counts from the region's start", () => {
    const res = run(codeRegion("sleep 2\nplay 60, sustain: 3\nsleep 2", { startBar: 4 }));
    expect(res.warnings[0]).toMatch(/from bar 5/);
  });
});

describe("codeRbForSong: the song's budget is spent in playback's order", () => {
  const code = { source: "play 60\nsleep 1\nplay 60\nsleep 1", valid: "play 60\nsleep 1\nplay 60\nsleep 1", seed: 1 };
  const two = (aMuted = false) => project(
    [synthTrack("lead", { synth: "prophet", mute: aMuted }), synthTrack("pad", { synth: "prophet" })],
    [
      region("a", "lead", 0, 1, notePattern(1, []), { name: "A", code }),
      region("b", "pad", 0, 1, notePattern(1, []), { name: "B", code }),
    ],
  );

  it("a region playback leaves silent for lack of notes is refused, not written in full", () => {
    // Each region plays 2 notes; the song has room for 3: the second one runs out.
    const res = codeRbForSong(two(), READY, { events: 3, steps: 1_000_000 });
    expect(res.get("a")!.refusals).toEqual([]);
    expect(res.get("b")!.refusals.join("\n")).toMatch(/note limit is used up/);
  });

  it("a muted track spends none of the budget", () => {
    const res = codeRbForSong(two(true), READY, { events: 3, steps: 1_000_000 });
    expect(res.has("a")).toBe(false);   // muted: not written
    expect(res.get("b")!.refusals).toEqual([]);
  });
});
