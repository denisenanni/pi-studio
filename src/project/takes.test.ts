import { describe, expect, it } from "vitest";
import { expand, placeTake, type Take } from "./takes";
import { buildRecordedRegion } from "./useRecorder";
import { hitPattern, note, notePattern, region, sampleTrack, synthTrack } from "../test/builders";

const take = (startBar: number, lengthBars: number, notes = [note(0, 72)]): Take =>
  ({ startBar, lengthBars, pattern: notePattern(Math.max(1, Math.ceil(lengthBars)), notes), name: "take" });
const notesOf = (p: { notes: { step: number; note: number }[] }) => p.notes.map((n) => [n.step, n.note]);

describe("expand", () => {
  it("repeats a 1-bar pattern to fill the region and honours the split offset", () => {
    const evs = expand(region("r", "t", 2, 2, notePattern(1, [note(0, 60), note(8, 62)]), { patternOffset: 0.5 }));
    // offset 0.5 bar: the region starts on the pattern's step 8
    expect(evs.map((e) => [e.at, e.kind === "note" ? e.note : 0])).toEqual([[2, 62], [2.5, 60], [3, 62], [3.5, 60]]);
  });
  it("cuts notes at the region end", () => {
    const [e] = expand(region("r", "t", 0, 0.5, notePattern(1, [note(4, 60, 16)])));
    expect(e.kind === "note" && e.dur).toBeCloseTo(0.25);
  });
});

describe("placeTake", () => {
  const existing = [region("r1", "lead", 0, 2, notePattern(1, [note(0, 60)])), region("other", "bass", 0, 4, notePattern(1, [note(0, 36)]))];

  it("with nothing underneath, the take becomes its own region", () => {
    const { remove, add } = placeTake(existing, "lead", take(4, 1), "merge");
    expect(remove).toEqual([]);
    expect([add.startBar, add.lengthBars]).toEqual([4, 1]);
  });
  it("merge adds the take's notes into the region it overlaps and spans both", () => {
    const { remove, add } = placeTake(existing, "lead", take(1, 2, [note(4, 72)]), "merge");
    expect(remove).toEqual(["r1"]); // the other track's region is untouched
    expect([add.startBar, add.lengthBars]).toEqual([0, 3]);
    // r1 plays 60 at bars 0 and 1; take adds 72 at bar 1.25
    expect(notesOf(add.pattern)).toEqual([[0, 60], [16, 60], [20, 72]]);
  });
  it("replace drops existing notes that start inside the take's range", () => {
    const { add } = placeTake(existing, "lead", take(1, 1, [note(4, 72)]), "replace");
    expect(notesOf(add.pattern)).toEqual([[0, 60], [20, 72]]);
  });
  it("joins every overlapped region into one", () => {
    const two = [region("a", "lead", 0, 1, notePattern(1, [note(0, 60)])), region("b", "lead", 2, 1, notePattern(1, [note(0, 64)]))];
    const { remove, add } = placeTake(two, "lead", take(0.5, 2, []), "merge");
    expect(remove.sort()).toEqual(["a", "b"]);
    expect([add.startBar, add.lengthBars]).toEqual([0, 3]);
    expect(notesOf(add.pattern)).toEqual([[0, 60], [32, 64]]);
  });
  it("two drum hits on one step keep the louder", () => {
    const drums = [region("d", "kick", 0, 1, hitPattern(1, [0]))];
    drums[0].pattern.stepParams[0] = { amp: 0.3 };
    const t: Take = { startBar: 0, lengthBars: 1, pattern: hitPattern(1, [0]), name: "t" };
    t.pattern.stepParams[0] = { amp: 0.9 };
    const { add } = placeTake(drums, "kick", t, "merge");
    expect(add.pattern.stepParams[0]).toEqual({ amp: 0.9 });
  });
});

describe("buildRecordedRegion", () => {
  const lead = synthTrack("lead");
  it("quantises to 1/16 by default and starts on the bar", () => {
    const r = buildRecordedRegion([{ note: 60, velocity: 127, start: 2.03, end: 2.27 }], lead, "1/16", null)!;
    expect([r.startBar, r.lengthBars]).toEqual([2, 1]);
    expect(notesOf(r.pattern)).toEqual([[0, 60]]); // 0.03 bar → step 0.48 → 0
    expect(r.pattern.notes[0].duration).toBe(4); // 0.24 bar → 3.84 → 4 steps
    expect(r.pattern.notes[0].velocity).toBe(1);
  });
  it("1/8 snaps to even steps", () => {
    const r = buildRecordedRegion([{ note: 60, velocity: 64, start: 0.09, end: 0.2 }], lead, "1/8", null)!;
    expect(r.pattern.notes[0].step).toBe(2); // 1.44 steps → 1 eighth = step 2
    expect(r.pattern.notes[0].duration).toBe(2);
  });
  it("off records at 1/64 resolution", () => {
    const r = buildRecordedRegion([{ note: 60, velocity: 64, start: 0.09, end: 0.2 }], lead, "off", null)!;
    expect(r.pattern.steps).toBe(64);
    expect(r.pattern.notes[0].step).toBe(6); // 0.09 × 64 = 5.76
  });
  it("a cycle take uses the cycle range and drops notes outside it", () => {
    const r = buildRecordedRegion(
      [{ note: 60, velocity: 100, start: 4.5, end: 4.6 }, { note: 61, velocity: 100, start: 7, end: 7.1 }],
      lead, "1/16", { start: 4, end: 6 },
    )!;
    expect([r.startBar, r.lengthBars]).toEqual([4, 2]);
    expect(notesOf(r.pattern)).toEqual([[8, 60]]);
  });
  it("sample tracks record hits with velocity as amp", () => {
    const r = buildRecordedRegion([{ note: 36, velocity: 64, start: 0.25, end: 0.3 }], sampleTrack("kick"), "1/16", null)!;
    expect(r.pattern.activeSteps[4]).toBe(true);
    expect(r.pattern.stepParams[4]).toEqual({ amp: 0.5 });
  });
  it("returns null when nothing was played", () => {
    expect(buildRecordedRegion([], lead, "1/16", null)).toBeNull();
  });
});
