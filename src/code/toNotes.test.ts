import { describe, expect, it } from "vitest";
import { codeToNotes } from "./toNotes";
import { expandRegion } from "./expand";
import { STREAM_LENGTH } from "./random";
import type { TableState } from "./randomTable";
import { emptyPattern } from "../project/types";
import type { Region } from "../project/types";
import { notePattern, project, region, synthTrack } from "../test/builders";
import { regionAsNotes } from "./toNotes";
import { exportRb } from "../project/exportRb";
import { parseProject, serializeProject } from "../project/projectFile";

const TABLE: TableState = { status: "ready", table: new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007) };

/** A one-bar code region on a beep track, with any other regions on that track given in `extra`. */
function setup(source: string, over: { lengthBars?: number; offsetBars?: number; extra?: Region[]; trackSynth?: string } = {}) {
  const t = synthTrack("t", { synth: over.trackSynth ?? "beep" });
  const r = region("r", "t", 0, over.lengthBars ?? 1, emptyPattern(1), {
    code: { source, valid: source, seed: 42, ...(over.offsetBars ? { offsetBars: over.offsetBars } : {}) },
  });
  return { p: project([t], [r, ...(over.extra ?? [])]), t, r };
}

describe("codeToNotes: what the notes play", () => {
  it("a play becomes a note at its step, and its args are the expansion's exactly", () => {
    const { p, t, r } = setup("play 60, amp: 0.3, release: 0.5");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.notes).toHaveLength(1);
    const n = res.notes[0];
    expect([n.step, n.note, n.velocity]).toEqual([0, 60, 1]);
    // The sequencer sends amp = note amp × velocity, and every other param as stored (sound.rb 3573-3578 pre-split).
    const exp = expandRegion({ valid: r.code!.valid!, seed: 42, passBeats: 4, regionBeats: 4, synth: "beep", table: TABLE.table });
    expect(n.params.amp * n.velocity).toBe(exp.events[0].params.amp);
    for (const [key, value] of Object.entries(exp.events[0].params)) {
      if (key === "amp") continue;
      expect(n.params[key], key).toBe(value);
    }
  });

  it("two identical notes at the same beat both survive", () => {
    const { p, t, r } = setup("play 60\nplay 60");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.notes.map((n) => [n.step, n.note])).toEqual([[0, 60], [0, 60]]);
    expect(new Set(res.notes.map((n) => n.id)).size).toBe(2);
  });

  it("a fractional pitch keeps its exact value", () => {
    const { p, t, r } = setup("play 53.123456789");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.notes[0].note).toBe(53.123456789);
  });

  it("40 sleeps of 0.1 convert: the float sum of the times does not refuse the pass", () => {
    const { p, t, r } = setup("40.times do\n  sleep 0.1\nend");
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(true);
  });

  it("a note's length stops at the region's end: a long release is not a tail past it", () => {
    const { p, t, r } = setup("play 60, sustain: 3, release: 2\nsleep 3\nplay 62, sustain: 0, release: 2");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    // Beat 0 has a 5-beat length (20 steps): clipped to the bar's 16 steps. Beat 3 has 1 beat left (4 steps), and its 2-beat release is clipped to it.
    expect(res.notes.map((n) => [n.step, n.duration])).toEqual([[0, 16], [12, 4]]);
  });

  it("a note with no length still gets one step, so it can be seen and picked up", () => {
    const { p, t, r } = setup("play 60, sustain: 0, release: 0");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.notes[0].duration).toBe(1);
  });

  it("the grid refusal names the time signature, since a beat is not whole steps in 3/4", () => {
    const { p, t, r } = setup("sleep 1\nplay 60");
    const threeFour = { ...p, timeSignature: [3, 4] as [number, number] };
    const res = codeToNotes(threeFour, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/off the 16th-note grid \(a 3\/4 bar has 16 steps\)/);
  });

  it("a note off the 16th-note grid is refused, and the refusal names the note", () => {
    const { p, t, r } = setup("sleep 0.1\nplay 60");
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusals.join("; ")).toMatch(/note 1 at beat 0\.1 is off the 16th-note grid/);
  });
});

describe("codeToNotes: what is refused", () => {
  it("a split region is refused", () => {
    const { p, t, r } = setup("play 60", { offsetBars: 1 });
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/right half of a split/);
  });

  it("the random table must be loaded", () => {
    const { p, t, r } = setup("play 60");
    const res = codeToNotes(p, r, t, { status: "idle" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/random table/);
  });

  it("notes on two synths are refused, naming the first note's synth", () => {
    const { p, t, r } = setup("play 60\nuse_synth :prophet\nplay 62");
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/more than one synth \(beep, prophet\)/);
  });
});

describe("codeToNotes: the synth", () => {
  it("one synth on a track with nothing else: the track switches to it", () => {
    const { p, t, r } = setup("use_synth :prophet\nplay 60");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.synth).toBe("prophet");
    expect(res.switchSynth).toBe(true);
  });

  it("a track that holds other regions is not switched, and the conversion says so", () => {
    const other = region("o", "t", 1, 1, notePattern(1, []));
    const { p, t, r } = setup("use_synth :prophet\nplay 60", { extra: [other] });
    const res = codeToNotes(p, r, t, TABLE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.refusals.join("; ")).toMatch(/holds other regions/);
  });

  it("the track's stored knob values are reported: the notes store their own", () => {
    const { p, r } = setup("play 60");
    // `bogus` is not a param of the synth, so no note carries it and the knob still applies there.
    const t = synthTrack("t", { synth: "beep", params: { release: 0.2, bogus: 1 } });
    const res = codeToNotes({ ...p, tracks: [t] }, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(res.overridden).toEqual(["release"]);
  });
});

describe("regionAsNotes: save, reopen and export", () => {
  it("the converted region is a piano-roll region, and its digits survive save, reopen and export", () => {
    const { p, t, r } = setup("play 53.123456789");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    const song = regionAsNotes(p, r, t, res);
    expect(song.regions[0].code).toBeUndefined();
    expect(song.regions[0].pattern.notes.map((n) => n.note)).toEqual([53.123456789]);
    const reopened = parseProject(serializeProject(song));
    expect(exportRb(reopened)).toMatch(/play 53\.123456789,/);
  });

  it("a track that switches synth takes the region's synth", () => {
    const { p, t, r } = setup("use_synth :prophet\nplay 60");
    const res = codeToNotes(p, r, t, TABLE);
    if (!res.ok) throw new Error(res.refusals.join("; "));
    expect(regionAsNotes(p, r, t, res).tracks[0].synth).toBe("prophet");
  });
});
