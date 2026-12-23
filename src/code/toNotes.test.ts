import { describe, expect, it } from "vitest";
import { applyConversion, codeToNotes, type ToNotes } from "./toNotes";
import { expandRegion } from "./expand";
import { STREAM_LENGTH } from "./random";
import type { TableState } from "./randomTable";
import { emptyPattern, type Project, type Region, type Track } from "../project/types";
import { note, notePattern, project, region, synthTrack } from "../test/builders";
import { exportRb } from "../project/exportRb";
import { parseProject, serializeProject } from "../project/projectFile";

const TABLE: TableState = { status: "ready", table: new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007) };
const counter = () => { let n = 0; return (prefix: string) => `${prefix}${++n}`; };

/** A one-bar code region on a beep track, with any other regions on that track given in `extra`. */
function setup(source: string, over: { lengthBars?: number; offsetBars?: number; extra?: Region[]; track?: Track; timeSignature?: [number, number] } = {}) {
  const t = over.track ?? synthTrack("t", { synth: "beep" });
  const r = region("r", "t", 0, over.lengthBars ?? 1, emptyPattern(1), {
    code: { source, valid: source, seed: 42, ...(over.offsetBars ? { offsetBars: over.offsetBars } : {}) },
  });
  const p = project([t], [r, ...(over.extra ?? [])], over.timeSignature ? { timeSignature: over.timeSignature } : {});
  return { p, t, r };
}

function ok(res: ToNotes): Extract<ToNotes, { ok: true }> {
  if (!res.ok) throw new Error(res.refusals.join("; "));
  return res;
}

describe("codeToNotes: what the notes play", () => {
  it("a play becomes a note at its step, and the sent args are the expansion's exactly", () => {
    const { p, t, r } = setup("play 60, amp: 0.3, release: 0.5");
    const res = ok(codeToNotes(p, r, t, TABLE));
    const n = res.parts[0].notes[0];
    expect([n.step, n.note]).toEqual([0, 60]);
    // The sequencer sends amp = params.amp × velocity: the amp is carried by velocity, params.amp is 1.
    const exp = expandRegion({ valid: r.code!.valid!, seed: 42, passBeats: 4, regionBeats: 4, synth: "beep", table: TABLE.table });
    expect(n.params.amp * n.velocity).toBe(exp.events[0].params.amp);
    for (const [key, value] of Object.entries(exp.events[0].params)) {
      if (key === "amp") continue;
      expect(n.params[key], key).toBe(value);
    }
  });

  it("the velocity carries the amp, so the piano roll shows the loudness and an edit changes it", () => {
    const { p, t, r } = setup("play 60, amp: 0.3");
    const n = ok(codeToNotes(p, r, t, TABLE)).parts[0].notes[0];
    expect(n.velocity).toBe(0.3);
    expect(n.params.amp).toBe(1);
  });

  it("an amp above 1 cannot be a velocity: the velocity is 1 and the amp stays in the params", () => {
    const { p, t, r } = setup("play 60, amp: 2");
    const n = ok(codeToNotes(p, r, t, TABLE)).parts[0].notes[0];
    expect([n.velocity, n.params.amp]).toEqual([1, 2]);
  });

  it("two identical notes at the same beat both survive", () => {
    const { p, t, r } = setup("play 60\nplay 60");
    expect(ok(codeToNotes(p, r, t, TABLE)).parts[0].notes.map((n) => [n.step, n.note])).toEqual([[0, 60], [0, 60]]);
  });

  it("a fractional pitch keeps its exact value", () => {
    const { p, t, r } = setup("play 53.123456789");
    expect(ok(codeToNotes(p, r, t, TABLE)).parts[0].notes[0].note).toBe(53.123456789);
  });

  it("a note's length stops at the region's end: a long release is not a tail past it", () => {
    const { p, t, r } = setup("play 60, release: 8");
    const n = ok(codeToNotes(p, r, t, TABLE)).parts[0].notes[0];
    expect(n.duration).toBe(16);
  });

  it("a note with no length still gets one step, so it can be seen and picked up", () => {
    const { p, t, r } = setup("play 60, sustain: 0, release: 0");
    expect(ok(codeToNotes(p, r, t, TABLE)).parts[0].notes[0].duration).toBe(1);
  });
});

describe("codeToNotes: the grid is the finest one the notes need (16 to 960 steps a bar), never quantised", () => {
  it("sixteenths need 16 steps a bar", () => {
    const { p, t, r } = setup("play 60\nsleep 0.25\nplay 62");
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.stepsPerBar).toBe(16);
    expect(res.parts[0].notes.map((n) => n.step)).toEqual([0, 1]);
  });

  it("triplets (a third of a beat) need 24 steps a bar, and the notes land on them", () => {
    const { p, t, r } = setup("play 60\nsleep 0.333333333333\nplay 62\nsleep 0.333333333333\nplay 64");
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.stepsPerBar).toBe(24);
    expect(res.parts[0].notes.map((n) => n.step)).toEqual([0, 2, 4]);
  });

  it("40 notes a tenth of a beat apart need 40 steps a bar", () => {
    const { p, t, r } = setup("40.times do\n  play 60\n  sleep 0.1\nend");
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.stepsPerBar).toBe(40);
    expect(res.parts[0].notes.map((n) => n.step)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it("40 sleeps of 0.1 with no notes convert to an empty region: sleep alone sets no grid", () => {
    const { p, t, r } = setup("40.times { sleep 0.1 }");
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.parts.flatMap((x) => x.notes)).toEqual([]);
    expect(res.stepsPerBar).toBe(16);
  });

  it("in 3/4 a beat is a third of the bar: the grid is 18 steps a bar", () => {
    const { p, t, r } = setup("play 60\nsleep 1\nplay 62", { timeSignature: [3, 4] });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.stepsPerBar).toBe(18);
    expect(res.parts[0].notes.map((n) => n.step)).toEqual([0, 6]);
  });

  it("a time no grid up to 960 steps a bar holds is refused, naming the note; nothing is rounded", () => {
    const { p, t, r } = setup("play 60\nsleep 0.1234567\nplay 62");
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/note 2 at beat 0\.1234567 .* 960 steps a bar/);
  });
});

describe("codeToNotes: split halves", () => {
  it("the right half converts to exactly the notes it plays, relative to its own start", () => {
    // Eight notes over a 2-bar pattern. The right half (beats 4 to 8) plays the last four.
    const source = "play 60\nsleep 1\nplay 62\nsleep 1\nplay 64\nsleep 1\nplay 67\nsleep 1\nplay 69\nsleep 1\nplay 71\nsleep 1\nplay 72\nsleep 1\nplay 74";
    const t = synthTrack("t", { synth: "beep" });
    const r = region("r", "t", 0, 1, emptyPattern(2), { code: { source, valid: source, seed: 42, offsetBars: 1 } });
    const res = ok(codeToNotes(project([t], [r]), r, t, TABLE));
    expect(res.parts[0].notes.map((n) => [n.step, n.note])).toEqual([[0, 69], [4, 71], [8, 72], [12, 74]]);
  });
});

describe("codeToNotes: refusals", () => {
  it("the random table must be loaded", () => {
    const { p, t, r } = setup("play 60");
    const res = codeToNotes(p, r, t, { status: "loading" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals[0]).toMatch(/not loaded yet/);
  });

  it("a region that plays nothing overrides no stored knob: there are no notes to override", () => {
    const t = synthTrack("t", { synth: "beep", params: { release: 0.2 }, rrandParams: { amp: [0.5, 1] } });
    const { p, r } = setup("sleep 1", { track: t });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect([res.overridden, res.overriddenRandom]).toEqual([[], []]);
  });

  it("a region whose code never parsed has nothing to convert", () => {
    const { p, t, r } = setup("play 60");
    const never = { ...r, code: { source: "play 6(", valid: null, seed: 1 } };
    const res = codeToNotes({ ...p, regions: [never] }, never, t, TABLE);
    expect(res.ok).toBe(false);
  });
});

describe("codeToNotes: where the notes go", () => {
  it("the code's synth is the track's: the notes stay on the track, and other regions do not matter", () => {
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, t, r } = setup("play 60", { extra: [other] });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.placement).toBe("inPlace");
    expect(res.parts.map((x) => x.synth)).toEqual(["beep"]);
  });

  it("one synth the track lacks, and nothing else on the track: the track switches its synth", () => {
    const t = synthTrack("t", { synth: "prophet", params: { cutoff: 90, release: 0.2 } });
    const { p, r } = setup("use_synth :beep\nplay 60", { track: t });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.placement).toBe("switch");
    expect(res.parts[0].synth).toBe("beep");
    expect(res.removed).toEqual(["cutoff"]);
    expect(res.overridden).toEqual(["release"]);
  });

  it("one synth the track lacks, with other regions on the track: the notes go to a new track", () => {
    const t = synthTrack("t", { synth: "prophet" });
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, r } = setup("use_synth :beep\nplay 60", { track: t, extra: [other] });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.placement).toBe("newTracks");
    expect(res.parts.map((x) => x.synth)).toEqual(["beep"]);
  });

  it("notes on two synths: the track's own synth stays in the region, and each other synth gets a new track", () => {
    const { p, r, t } = setup("play 60\nuse_synth :prophet\nplay 62");
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.placement).toBe("newTracks");
    expect(res.parts.map((x) => [x.synth, x.onTrack, x.notes.map((n) => n.note)])).toEqual([["beep", true, [60]], ["prophet", false, [62]]]);
  });

  it("the track's own synth keeps its knobs and random pins; the new tracks get neither", () => {
    const t = synthTrack("t", { synth: "beep", params: { release: 0.2 }, rrandParams: { amp: [0.5, 1] } });
    const { p, r } = setup("play 60\nuse_synth :prophet\nplay 62", { track: t });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect([res.overridden, res.overriddenRandom]).toEqual([["release"], ["amp"]]);
    expect(res.parts[0].notes[0].rrandParams).toEqual({ amp: [1, 1] });
    expect(res.parts[1].notes[0].rrandParams).toEqual({});
  });

  it("a stored knob, and a stored random range, that the notes now override are reported", () => {
    const t = synthTrack("t", { synth: "beep", params: { release: 0.2 }, rrandParams: { amp: [0.5, 1] } });
    const { p, r } = setup("play 60", { track: t });
    const res = ok(codeToNotes(p, r, t, TABLE));
    expect(res.overridden).toEqual(["release"]);
    expect(res.overriddenRandom).toEqual(["amp"]);
    // The random range would redraw the amp, which the code does not do: the note's own range pins it at its value.
    expect(res.parts[0].notes[0].rrandParams).toEqual({ amp: [1, 1] });
  });
});

describe("applyConversion: the project afterwards", () => {
  it("in place: the region keeps its place and gets the notes; the other region and the track are untouched", () => {
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, t, r } = setup("play 60", { extra: [other] });
    const out = applyConversion(p, r, t, ok(codeToNotes(p, r, t, TABLE)), counter());
    expect(out.tracks).toEqual([t]);
    expect(out.regions.find((x) => x.id === "o")).toEqual(other);
    const converted = out.regions.find((x) => x.id === "r")!;
    expect(converted.code).toBeUndefined();
    expect(converted.pattern.notes.map((n) => n.note)).toEqual([60]);
  });

  it("a switch: the track takes the synth and loses the knobs the new synth lacks", () => {
    const t = synthTrack("t", { synth: "prophet", params: { cutoff: 90, release: 0.2 } });
    const { p, r } = setup("use_synth :beep\nplay 60", { track: t });
    const out = applyConversion(p, r, t, ok(codeToNotes(p, r, t, TABLE)), counter());
    expect(out.tracks[0]).toMatchObject({ synth: "beep", params: { release: 0.2 } });
  });

  it("new tracks: each copies the fader, pan, effects, mute and solo, keeps no knobs, and the original track keeps its other regions", () => {
    const t = synthTrack("t", {
      synth: "prophet", volumeDb: -9, pan: 0.4, mute: false, solo: true,
      fxChain: [{ id: "fx1", fxKey: "reverb", params: { mix: 0.3 } }], params: { cutoff: 90 },
    });
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, r } = setup("play 60\nuse_synth :beep\nplay 62", { track: t, extra: [other] });
    const out = applyConversion(p, r, t, ok(codeToNotes(p, r, t, TABLE)), counter());
    // The prophet notes stay in the region on the track; the beep notes go to a new track.
    expect(out.regions.find((x) => x.id === "r")?.trackId).toBe("t");
    expect(out.regions.find((x) => x.id === "o")?.trackId).toBe("t");
    const [orig, a] = out.tracks;
    expect(orig).toBe(t);
    expect(out.tracks).toHaveLength(2);
    for (const nt of [a]) {
      expect(nt).toMatchObject({ volumeDb: -9, pan: 0.4, mute: false, solo: true, params: {}, rrandParams: {}, color: t.color });
      expect(nt.fxChain).toHaveLength(1);
      expect(nt.fxChain[0]).toMatchObject({ fxKey: "reverb", params: { mix: 0.3 } });
      expect(nt.fxChain[0].id).not.toBe("fx1");
    }
    expect(a.synth).toBe("beep");
    const notesOf = (trackId: string) => out.regions.filter((x) => x.trackId === trackId).flatMap((x) => x.pattern.notes.map((n) => n.note));
    expect([notesOf(t.id), notesOf(a.id)]).toEqual([[60, 72], [62]]);
  });

  it("new tracks get names no other track has, when a track of that name exists already", () => {
    const t = synthTrack("t", { synth: "beep" });
    const taken = synthTrack("t (prophet)", { synth: "prophet" });
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, r } = setup("use_synth :prophet\nplay 60", { track: t, extra: [other] });
    const withTaken = { ...p, tracks: [...p.tracks, taken] };
    const conv = ok(codeToNotes(withTaken, r, t, TABLE));
    expect(conv.placement).toBe("newTracks");
    const out = applyConversion(withTaken, r, t, conv, counter());
    // The new track goes after its source, and takes a number because "t (prophet)" is taken.
    expect(out.tracks.map((x) => x.name)).toEqual(["t", "t (prophet) 2", "t (prophet)"]);
  });

  it("the dialog's track name is the one the conversion creates, numbered when the name is taken", () => {
    const t = synthTrack("t", { synth: "beep" });
    const taken = synthTrack("t (prophet)", { synth: "prophet" });
    const other = region("o", "t", 0, 1, notePattern(1, [note(0, 72)]));
    const { p, r } = setup("use_synth :prophet\nplay 60", { track: t, extra: [other] });
    const withTaken = { ...p, tracks: [...p.tracks, taken] };
    const conv = ok(codeToNotes(withTaken, r, t, TABLE));
    expect(conv.parts.find((x) => !x.onTrack)?.name).toBe("t (prophet) 2");
  });

  it("the converted notes save, reopen and export with their digits", () => {
    const { p, t, r } = setup("play 53.123456789");
    const out = applyConversion(p, r, t, ok(codeToNotes(p, r, t, TABLE)), counter());
    const reopened = parseProject(serializeProject(out as Project));
    expect(exportRb(reopened)).toContain("53.123456789");
  });
});
