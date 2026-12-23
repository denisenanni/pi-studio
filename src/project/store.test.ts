import { describe, expect, it } from "vitest";
import { reducer, type Action, type StoreState } from "./store";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";
import type { Project } from "./types";
import { emptyPattern } from "./types";
import { codeToNotes } from "../code/toNotes";

const base = (): Project => project(
  [synthTrack("lead"), synthTrack("bass"), sampleTrack("kick")],
  [
    region("r1", "lead", 0, 4, notePattern(1, [note(0, 60), note(8, 64)])),
    region("r2", "bass", 2, 2, notePattern(1, [note(0, 36)])),
    region("r3", "kick", 0, 8, hitPattern(1, [0, 4, 8, 12])),
  ],
);
const state = (p: Project = base()): StoreState => ({ project: p, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] });
const run = (s: StoreState, ...actions: Action[]) => actions.reduce(reducer, s);
const regionById = (s: StoreState, id: string) => s.project.regions.find((r) => r.id === id)!;

describe("undo / redo", () => {
  it("undo restores the previous project and redo re-applies it", () => {
    const s0 = state();
    const moved = run(s0, { type: "moveRegions", regionIds: ["r1"], deltaBars: 2 });
    expect(regionById(moved, "r1").startBar).toBe(2);
    const undone = run(moved, { type: "undo" });
    expect(undone.project).toBe(s0.project);
    const redone = run(undone, { type: "redo" });
    expect(regionById(redone, "r1").startBar).toBe(2);
  });
  it("a new edit after undo clears the redo stack", () => {
    const s = run(state(), { type: "moveRegions", regionIds: ["r1"], deltaBars: 1 }, { type: "undo" }, { type: "resizeRegion", regionId: "r2", lengthBars: 3 });
    expect(s.redo).toHaveLength(0);
    expect(run(s, { type: "redo" })).toBe(s);
  });
  it("undo with an empty history does nothing", () => {
    const s = state();
    expect(run(s, { type: "undo" })).toBe(s);
  });
  it("keeps at most 100 undo steps", () => {
    let s = state();
    for (let i = 0; i < 120; i++) s = run(s, { type: "resizeRegion", regionId: "r1", lengthBars: 1 + (i % 7) });
    expect(s.undo.length).toBe(100);
  });
  it("load replaces the song and resets the history", () => {
    const s = run(state(), { type: "moveRegions", regionIds: ["r1"], deltaBars: 1 });
    const other = project([synthTrack("x")], []);
    const loaded = run(s, { type: "load", project: other });
    expect(loaded.project).toBe(other);
    expect(loaded.undo).toHaveLength(0);
    expect(loaded.selection.trackId).toBe("x");
  });
  it("non-undoable fader moves don't add history; checkpoint does", () => {
    const s = run(state(), { type: "updateTrack", trackId: "lead", patch: { volumeDb: -3 }, undoable: false });
    expect(s.undo).toHaveLength(0);
    expect(s.project.tracks[0].volumeDb).toBe(-3);
    expect(run(s, { type: "checkpoint" }).undo).toHaveLength(1);
  });
});

describe("tracks", () => {
  it("delete removes the track with its regions; undo brings both back", () => {
    const s = run(state(), { type: "deleteTrack", trackId: "bass" });
    expect(s.project.tracks.map((t) => t.id)).toEqual(["lead", "kick"]);
    expect(s.project.regions.some((r) => r.trackId === "bass")).toBe(false);
    const u = run(s, { type: "undo" });
    expect(u.project.tracks.map((t) => t.id)).toEqual(["lead", "bass", "kick"]);
    expect(regionById(u, "r2").trackId).toBe("bass");
  });
  it("duplicate inserts a copy below with its regions, not soloed", () => {
    const s0 = state(project([synthTrack("lead", { solo: true })], [region("r1", "lead", 0, 4, notePattern(1, [note(0, 60)]))]));
    const s = run(s0, { type: "duplicateTrack", trackId: "lead" });
    const [orig, copy] = s.project.tracks;
    expect(orig.id).toBe("lead");
    expect(copy.name).toBe("lead copy");
    expect(copy.solo).toBe(false);
    const copied = s.project.regions.filter((r) => r.trackId === copy.id);
    expect(copied).toHaveLength(1);
    expect(copied[0].pattern.notes[0].note).toBe(60);
    expect(copied[0].pattern).not.toBe(regionById(s, "r1").pattern); // deep copy
  });
});

describe("regions", () => {
  it("move shifts by bars and never before bar 1", () => {
    const s = run(state(), { type: "moveRegions", regionIds: ["r2"], deltaBars: -5 });
    expect(regionById(s, "r2").startBar).toBe(0);
  });
  it("move to another track only lands on a track of the same kind", () => {
    const toBass = run(state(), { type: "moveRegions", regionIds: ["r1"], deltaBars: 0, trackDelta: 1 });
    expect(regionById(toBass, "r1").trackId).toBe("bass");
    const toKick = run(state(), { type: "moveRegions", regionIds: ["r2"], deltaBars: 0, trackDelta: 1 });
    expect(regionById(toKick, "r2").trackId).toBe("bass"); // kick is a sample track
  });
  it("copy (⌥-drag) keeps the original and selects the copy", () => {
    const s = run(state(), { type: "moveRegions", regionIds: ["r1"], deltaBars: 4, copy: true });
    expect(regionById(s, "r1").startBar).toBe(0);
    const copy = s.project.regions.find((r) => s.selection.regionIds.includes(r.id))!;
    expect(copy.startBar).toBe(4);
    expect(copy.id).not.toBe("r1");
  });
  it("a no-op move adds no undo step", () => {
    const s = state();
    expect(run(s, { type: "moveRegions", regionIds: ["r1"], deltaBars: 0 })).toBe(s);
  });
  it("resize clamps to a quarter bar", () => {
    expect(regionById(run(state(), { type: "resizeRegion", regionId: "r1", lengthBars: 0 }), "r1").lengthBars).toBe(0.25);
  });
  it("split cuts at the bar and the right half keeps the pattern phase", () => {
    const s = run(state(), { type: "splitRegions", regionIds: ["r1"], atBar: 1.5 });
    const left = regionById(s, "r1");
    const right = s.project.regions.find((r) => r.id === s.selection.regionIds[0])!;
    expect([left.startBar, left.lengthBars]).toEqual([0, 1.5]);
    expect([right.startBar, right.lengthBars, right.patternOffset]).toEqual([1.5, 2.5, 1.5]);
  });
  it("split too close to an edge does nothing", () => {
    const s = state();
    expect(run(s, { type: "splitRegions", regionIds: ["r1"], atBar: 0.1 })).toBe(s);
  });
  it("duplicate places copies right after the selection", () => {
    const s = run(state(), { type: "duplicateRegions", regionIds: ["r1", "r2"] });
    const copies = s.project.regions.filter((r) => s.selection.regionIds.includes(r.id));
    expect(copies.map((r) => r.startBar).sort()).toEqual([4, 6]); // span 0..4 → shifted by 4
  });
  it("delete removes the regions and clears the selection", () => {
    const s = run(state(), { type: "deleteRegions", regionIds: ["r1", "r3"] });
    expect(s.project.regions.map((r) => r.id)).toEqual(["r2"]);
    expect(s.selection.regionIds).toEqual([]);
  });
});

describe("song", () => {
  it("setCycle updates only the given fields", () => {
    const s = run(state(), { type: "setCycle", startBar: 2, endBar: 6 }, { type: "setCycle", on: true });
    expect(s.project.cycle).toEqual({ on: true, startBar: 2, endBar: 6 });
  });
  it("importTracks appends tracks, takes tempo and grows the song to whole 8-bar blocks", () => {
    const s = run(state(), {
      type: "importTracks", bpm: 93, timeSignature: [3, 4],
      tracks: [synthTrack("imp")], regions: [region("ri", "imp", 10, 9, notePattern(1, []))],
    });
    expect(s.project.bpm).toBe(93);
    expect(s.project.timeSignature).toEqual([3, 4]);
    expect(s.project.tracks.at(-1)!.id).toBe("imp");
    expect(s.project.lengthBars).toBe(24); // end at 19 → 24
  });
  it("setName is not an undo step", () => {
    expect(run(state(), { type: "setName", name: "Song" }).undo).toHaveLength(0);
  });

  it("one take recorded on several tracks adds a region to each and is one undo step", () => {
    const start = state();
    const take = { startBar: 6, lengthBars: 2, name: "Take", pattern: notePattern(1, [note(0, 60)]) }; // clear of the base regions
    const after = reducer(start, { type: "recordTakes", takes: [{ trackId: "lead", take }, { trackId: "bass", take }], mode: "merge" });
    const onLead = after.project.regions.filter((r) => r.trackId === "lead" && r.name === "Take");
    const onBass = after.project.regions.filter((r) => r.trackId === "bass" && r.name === "Take");
    expect(onLead).toHaveLength(1);
    expect(onBass).toHaveLength(1);
    expect(after.undo).toHaveLength(start.undo.length + 1);
  });
});

describe("code regions under edits (task 7)", () => {
  const code = { source: "play 60", valid: "play 60", seed: 99 };
  const withCode = (): Project => project(
    [synthTrack("lead"), synthTrack("bass")],
    [
      region("c", "lead", 0, 4, notePattern(1, []), { code }),
      region("n", "lead", 6, 2, notePattern(1, [note(0, 60)])),
    ],
  );
  const byId = (s: StoreState, id: string) => s.project.regions.find((r) => r.id === id)!;

  it("split keeps the code and the seed on both halves; the right half continues from the cut", () => {
    const s = run(state(withCode()), { type: "splitRegions", regionIds: ["c"], atBar: 1 });
    expect(byId(s, "c").code).toEqual(code);   // the left half keeps the code as it was
    const right = s.project.regions.find((r) => r.id !== "c" && r.startBar === 1)!;
    expect(right.code).toEqual({ ...code, offsetBars: 1 });
    expect(right.lengthBars).toBe(3);
    expect(right.patternOffset).toBeUndefined();   // a code region's phase is its code offset, not the pattern's
  });

  it("splitting the right half again adds up the offsets", () => {
    const once = run(state(withCode()), { type: "splitRegions", regionIds: ["c"], atBar: 1 });
    const right = once.project.regions.find((r) => r.id !== "c" && r.startBar === 1)!;
    const twice = run(once, { type: "splitRegions", regionIds: [right.id], atBar: 2 });
    const last = twice.project.regions.find((r) => r.startBar === 2)!;
    expect(last.code).toEqual({ ...code, offsetBars: 2 });
  });

  it("duplicating a code region keeps its code and seed", () => {
    const s = run(state(withCode()), { type: "duplicateRegions", regionIds: ["c"] });
    const copy = s.project.regions.find((r) => r.id !== "c" && r.code)!;
    expect(copy.code).toEqual(code);
  });

  it("a copy made by ⌥-drag keeps the seed", () => {
    const s = run(state(withCode()), { type: "moveRegions", regionIds: ["c"], deltaBars: 8, copy: true });
    const copy = s.project.regions.find((r) => r.id !== "c" && r.code)!;
    expect(copy.code?.seed).toBe(99);
  });

  it("the piano roll can never add notes to a code region, but its length (the pass) can change", () => {
    const s = run(state(withCode()), { type: "updatePattern", regionId: "c", pattern: notePattern(1, [note(0, 60)]) });
    expect(byId(s, "c").pattern.notes).toEqual([]);
    const longer = run(state(withCode()), { type: "updatePattern", regionId: "c", pattern: { ...notePattern(2, []) } });
    expect(byId(longer, "c").pattern.bars).toBe(2);
    expect(byId(longer, "c").code).toEqual(code);
  });

  it("the piano roll still adds notes to an ordinary region", () => {
    const s = run(state(withCode()), { type: "updatePattern", regionId: "n", pattern: notePattern(1, [note(4, 62)]) });
    expect(byId(s, "n").pattern.notes.map((n) => n.note)).toEqual([62]);
  });

  it("a take over a code region keeps the region and goes whole to a new '<track> (take)' track", () => {
    const take = { startBar: 1, lengthBars: 2, name: "Take 1", pattern: notePattern(2, [note(0, 70)]) };
    const s = run(state(withCode()), { type: "recordTakes", takes: [{ trackId: "lead", take }], mode: "merge" });
    expect(byId(s, "c").code).toEqual(code);             // the code region survives, untouched
    expect(byId(s, "c").lengthBars).toBe(4);
    const newTrack = s.project.tracks.find((t) => t.name === "lead (take)")!;
    expect(newTrack).toBeDefined();
    expect(newTrack.synth).toBe("beep");                  // the same instrument …
    expect(newTrack.volumeDb).toBe(s.project.tracks.find((t) => t.id === "lead")!.volumeDb);   // … and channel settings
    const placed = s.project.regions.find((r) => r.trackId === newTrack.id)!;
    expect(placed.startBar).toBe(1);
    expect(placed.pattern.notes.map((n) => n.note)).toEqual([70]);
    expect(s.project.tracks.findIndex((t) => t.id === newTrack.id)).toBe(s.project.tracks.findIndex((t) => t.id === "lead") + 1);
  });

  it("a take over a code region in replace mode also goes to the new track", () => {
    const take = { startBar: 1, lengthBars: 2, name: "Take 1", pattern: notePattern(2, [note(0, 70)]) };
    const s = run(state(withCode()), { type: "recordTakes", takes: [{ trackId: "lead", take }], mode: "replace" });
    expect(byId(s, "c").code).toEqual(code);
    expect(s.project.tracks.some((t) => t.name === "lead (take)")).toBe(true);
  });

  it("a take that misses the code region merges as before (no new track)", () => {
    const take = { startBar: 8, lengthBars: 1, name: "Take 1", pattern: notePattern(1, [note(0, 70)]) };
    const s = run(state(withCode()), { type: "recordTakes", takes: [{ trackId: "lead", take }], mode: "merge" });
    expect(s.project.tracks).toHaveLength(2);
    expect(byId(s, "c").code).toEqual(code);
  });

  it("duplicating a track copies its code regions with the same code and seed", () => {
    const s = run(state(withCode()), { type: "duplicateTrack", trackId: "lead" });
    const copy = s.project.regions.find((r) => r.trackId !== "lead" && r.code)!;
    expect(copy.code).toEqual(code);
  });
});

describe("record over a code region: two takes on one track (review of task 7)", () => {
  it("two takes on the same track over its code region share one new '(take)' track", () => {
    const code = { source: "play 60", valid: "play 60", seed: 1 };
    const p = project([synthTrack("lead")], [region("c", "lead", 0, 8, notePattern(1, []), { code })]);
    const take = (startBar: number) => ({ startBar, lengthBars: 1, name: "Take", pattern: notePattern(1, [note(0, 70)]) });
    const s = run(state(p), { type: "recordTakes", takes: [{ trackId: "lead", take: take(1) }, { trackId: "lead", take: take(3) }], mode: "merge" });
    expect(s.project.tracks.filter((t) => t.name === "lead (take)")).toHaveLength(1);
    const copy = s.project.tracks.find((t) => t.name === "lead (take)")!;
    expect(s.project.regions.filter((r) => r.trackId === copy.id).map((r) => r.startBar).sort()).toEqual([1, 3]);
    expect(s.project.regions.find((r) => r.id === "c")?.code).toEqual(code);
  });
});

describe("the code editor's actions (task 8)", () => {
  const code = { source: "play 60", valid: "play 60", seed: 5 };
  const withCode = () => project([synthTrack("lead"), sampleTrack("kick")], [region("c", "lead", 0, 4, notePattern(1, []), { code })]);
  const codeOf = (s: StoreState) => s.project.regions.find((r) => r.id === "c")!.code!;

  it("setCode saves the text; it becomes the valid version only when it parses", () => {
    const s1 = run(state(withCode()), { type: "setCode", regionId: "c", source: "play 62\nsleep 1" });
    expect(codeOf(s1)).toEqual({ source: "play 62\nsleep 1", valid: "play 62\nsleep 1", seed: 5 });
    const broken = run(s1, { type: "setCode", regionId: "c", source: "play 6 +" });
    expect(codeOf(broken)).toEqual({ source: "play 6 +", valid: "play 62\nsleep 1", seed: 5 });   // the last good code keeps playing
  });

  it("setCode with the same text adds no undo step", () => {
    const s = run(state(withCode()), { type: "setCode", regionId: "c", source: "play 60" });
    expect(s.undo).toHaveLength(0);
  });

  it("one burst of typing, sent as one setCode, is one undo step", () => {
    const s = run(state(withCode()), { type: "setCode", regionId: "c", source: "play 61" });
    expect(s.undo).toHaveLength(1);
    expect(run(s, { type: "undo" }).project.regions[0].code).toEqual(code);
  });

  it("setCodeSeed changes the seed and keeps the code", () => {
    const s = run(state(withCode()), { type: "setCodeSeed", regionId: "c", seed: 123 });
    expect(codeOf(s)).toEqual({ ...code, seed: 123 });
  });

  it("addCodeRegion adds a code region with valid code on a synth track, selected", () => {
    const s = run(state(withCode()), { type: "addCodeRegion", trackId: "lead", startBar: 4, lengthBars: 4, source: "play 64", seed: 9 });
    const added = s.project.regions.find((r) => r.startBar === 4)!;
    expect(added.trackId).toBe("lead");
    expect(added.code).toEqual({ source: "play 64", valid: "play 64", seed: 9 });
    expect(s.selection.regionIds).toEqual([added.id]);
  });

  it("addCodeRegion with code that does not parse starts never valid (silent until it is fixed)", () => {
    const s = run(state(withCode()), { type: "addCodeRegion", trackId: "lead", startBar: 4, lengthBars: 4, source: "play +", seed: 9 });
    expect(s.project.regions.find((r) => r.startBar === 4)!.code?.valid).toBeNull();
  });

  it("addCodeRegion is refused on a sample track", () => {
    const s = run(state(withCode()), { type: "addCodeRegion", trackId: "kick", startBar: 4, lengthBars: 4, source: "play 60", seed: 9 });
    expect(s.project.regions).toHaveLength(1);
  });
});

describe("convertCodeToNotes: one action, one undo", () => {
  const TABLE = { status: "ready" as const, table: new Float64Array(441000).map((_, i) => ((i * 7919) % 10007) / 10007) };
  const codeProject = (): Project => project(
    [synthTrack("lead")],
    [region("c", "lead", 0, 1, emptyPattern(1), { code: { source: "play 60\nplay 62", valid: "play 60\nplay 62", seed: 1 } })],
  );

  it("the region becomes notes, and one undo brings the code back exactly", () => {
    const s0 = state(codeProject());
    const r = s0.project.regions[0];
    const conversion = codeToNotes(s0.project, r, s0.project.tracks[0], TABLE);
    if (!conversion.ok) throw new Error(conversion.refusals.join("; "));
    const converted = run(s0, { type: "convertCodeToNotes", regionId: "c", conversion });
    expect(regionById(converted, "c").code).toBeUndefined();
    expect(regionById(converted, "c").pattern.notes.map((n) => n.note)).toEqual([60, 62]);
    expect(converted.undo).toHaveLength(s0.undo.length + 1);
    const undone = run(converted, { type: "undo" });
    expect(undone.project).toBe(s0.project);
  });

  it("the track's own synth stays in the region; another synth goes to a new track, and one undo takes it away again", () => {
    const s0 = state(project([synthTrack("lead", { synth: "beep", volumeDb: -9 })], [region("c", "lead", 0, 1, emptyPattern(1), {
      code: { source: "play 60\nuse_synth :prophet\nplay 62", valid: "play 60\nuse_synth :prophet\nplay 62", seed: 3 },
    })]));
    const r = s0.project.regions[0];
    const conversion = codeToNotes(s0.project, r, s0.project.tracks[0], TABLE);
    if (!conversion.ok) throw new Error(conversion.refusals.join("; "));
    const converted = run(s0, { type: "convertCodeToNotes", regionId: "c", conversion });
    expect(converted.project.tracks.map((t) => [t.name, t.synth, t.volumeDb])).toEqual([["lead", "beep", -9], ["lead (prophet)", "prophet", -9]]);
    expect(converted.project.regions.map((x) => [x.trackId, x.pattern.notes.map((n) => n.note)])).toEqual([["lead", [60]], [converted.project.tracks[1].id, [62]]]);
    expect(run(converted, { type: "undo" }).project).toBe(s0.project);
  });

  it("a conversion worked out before an undo is not applied: the project stays as it is", () => {
    const s0 = state(codeProject());
    const r = s0.project.regions[0];
    const conversion = codeToNotes(s0.project, r, s0.project.tracks[0], TABLE);
    if (!conversion.ok) throw new Error(conversion.refusals.join("; "));
    const edited = run(s0, { type: "setCodeSeed", regionId: "c", seed: 99 });   // the basis changes
    expect(run(edited, { type: "convertCodeToNotes", regionId: "c", conversion }).project).toBe(edited.project);
  });

  it("new tracks take colours of their own, not the source track's", () => {
    const s0 = state(project([synthTrack("lead", { synth: "beep", color: "#ff0000" })], [region("c", "lead", 0, 1, emptyPattern(1), {
      code: { source: "play 60\nuse_synth :prophet\nplay 62", valid: "play 60\nuse_synth :prophet\nplay 62", seed: 3 },
    })]));
    const conversion = codeToNotes(s0.project, s0.project.regions[0], s0.project.tracks[0], TABLE);
    if (!conversion.ok) throw new Error(conversion.refusals.join("; "));
    const converted = run(s0, { type: "convertCodeToNotes", regionId: "c", conversion });
    expect(converted.project.tracks[1].color).not.toBe("#ff0000");
  });

  it("a region without code is left alone", () => {
    const s0 = state(project([synthTrack("lead")], [region("n", "lead", 0, 1, notePattern(1, [note(0, 60)]))]));
    const conversion = { ok: true as const, basis: "b", placement: "inPlace" as const, bars: 1, stepsPerBar: 16, parts: [{ synth: "beep", onTrack: true, notes: [] }], overridden: [], overriddenRandom: [], removed: [] };
    expect(run(s0, { type: "convertCodeToNotes", regionId: "n", conversion })).toBe(s0);
  });
});
