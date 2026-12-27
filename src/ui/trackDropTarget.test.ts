import { describe, expect, it } from "vitest";
import { dropHintFor, placeAt, trackDropTarget, type Place, type TrackSlot } from "./trackDropTarget";

const tracks: TrackSlot[] = [
  { id: "s1", kind: "synth", name: "Synth 1", fxCount: 0 },
  { id: "k1", kind: "sample", name: "Stereo pad", fxCount: 0 },
];
const sample = { kind: "sample" as const, label: "Mono tone" };
const fx = { kind: "fx" as const, label: "Reverb" };
const at = (where: Place["where"], row: number, bar = 0): Place => ({ where, row, bar });

describe("a sample dropped on the left column (track names)", () => {
  it("on a sample track's name: that track's sample is replaced", () => {
    expect(trackDropTarget(at("headers", 1, 5), sample, tracks)).toMatchObject({ row: 1, swap: true, trackId: "k1", bar: 0 });
  });
  it("below the last track name: a new track at bar 1", () => {
    expect(trackDropTarget(at("headers", 2, 5), sample, tracks)).toMatchObject({ row: 2, swap: false, trackId: null, bar: 0 });
  });
  it("on a synth track's name: a new track at bar 1 (a sample does not replace a synth)", () => {
    expect(trackDropTarget(at("headers", 0, 5), sample, tracks)).toMatchObject({ row: 2, swap: false, bar: 0 });
  });
});

describe("a sample dropped on the ruler or empty space", () => {
  it("on the ruler at bar 5: a new track at bar 5, same as empty space at that bar", () => {
    const ruler = trackDropTarget(at("ruler", 2, 4), sample, tracks);
    const empty = trackDropTarget(at("lanes", 2, 4), sample, tracks);
    expect(ruler).toEqual(empty);
    expect(ruler).toMatchObject({ row: 2, bar: 4, swap: false });
  });
  it("on an existing sample track's lane at a bar: that track's sample is replaced, at the bar", () => {
    expect(trackDropTarget(at("lanes", 1, 3), sample, tracks)).toMatchObject({ row: 1, swap: true, trackId: "k1", bar: 3 });
  });
});

describe("effects", () => {
  it("on a track name or lane with room: added to that track", () => {
    expect(trackDropTarget(at("headers", 0), fx, tracks)).toMatchObject({ fx: true, trackId: "s1", label: "Add Reverb to Synth 1" });
  });
  it("on the ruler or empty space: refused, with the reason", () => {
    expect(trackDropTarget(at("ruler", 2), fx, tracks)).toEqual({ refused: expect.stringMatching(/track/) });
    expect(trackDropTarget(at("lanes", 2), fx, tracks)).toEqual({ refused: expect.stringMatching(/track/) });
  });
});

describe("outside the grid", () => {
  it("the toolbar or the ruler corner: refused, with where to drop", () => {
    expect(trackDropTarget(at("outside", 0), sample, tracks)).toEqual({ refused: expect.stringMatching(/track name/) });
    expect(trackDropTarget(at("corner", 0), sample, tracks)).toEqual({ refused: expect.stringMatching(/track name/) });
  });
});

describe("placeAt: where the pointer is, from the real rectangles (CSS pixels)", () => {
  // The Tracks grid at the recorded window size: headers 0–160 wide, lanes from x 160, ruler 32 tall, rows 64 tall.
  const geo = {
    headers: { left: 0, top: 100, right: 160, bottom: 800 },
    lanes: { left: 160, top: 100, right: 1280, bottom: 800 },
    scrollTop: 0, scrollLeft: 0, barPx: 80, grid: 1, rulerH: 32, trackH: 64,
  };
  it("a point in the left column under the second track: headers, row 2", () => {
    expect(placeAt(80, 100 + 32 + 2 * 64 + 10, geo)).toEqual({ where: "headers", row: 2, bar: 0 });
  });
  it("the ruler above the lanes at bar 5 (x 160 + 4 bars): ruler, row = number of tracks is decided later", () => {
    expect(placeAt(160 + 4 * 80 + 5, 100 + 10, geo)).toEqual({ where: "ruler", row: 0, bar: 4 });
  });
  it("empty lanes below the second track at bar 3: lanes, row 2", () => {
    expect(placeAt(160 + 3 * 80 + 5, 100 + 32 + 2 * 64 + 5, geo)).toEqual({ where: "lanes", row: 2, bar: 3 });
  });
  it("the ruler corner (top left of the headers): corner", () => {
    expect(placeAt(20, 110, geo)).toEqual({ where: "corner", row: 0, bar: 0 });
  });
  it("outside both: outside", () => {
    expect(placeAt(20, 50, geo)).toEqual({ where: "outside", row: 0, bar: 0 });
  });
});

describe("the hint while dragging: only over the Tracks grid", () => {
  it("a point outside the grid (over the Library or the Editor) shows no hint at all", () => {
    expect(dropHintFor(at("outside", 0), sample, tracks)).toBeNull();
    expect(dropHintFor(at("outside", 0), fx, tracks)).toBeNull();
  });
  it("a point over the grid shows the same outcome as the drop would", () => {
    expect(dropHintFor(at("headers", 1, 5), sample, tracks)).toEqual(trackDropTarget(at("headers", 1, 5), sample, tracks));
    expect(dropHintFor(at("ruler", 2), fx, tracks)).toEqual({ refused: expect.stringMatching(/track/) });
  });
});
