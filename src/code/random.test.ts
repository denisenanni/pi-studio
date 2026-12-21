import { describe, expect, it } from "vitest";
import { SpRandom, STREAM_LENGTH } from "./random";

// A synthetic table: value i is i / STREAM_LENGTH, so an index is visible in the number itself.
// (The real table is not in the repo; see TODO.md, Code regions.)
function table(): Float64Array {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = i / STREAM_LENGTH;
  return t;
}
const at = (i: number) => i / STREAM_LENGTH;

describe("SpRandom", () => {
  it("rejects a table of the wrong length", () => {
    expect(() => new SpRandom(new Float64Array(10))).toThrow(/441000/);
  });

  it("reads (seed + idx + 1) mod length, as rand_peek does", () => {
    const r = new SpRandom(table(), 0);
    expect(r.peek(1, 0)).toBeCloseTo(at(1), 12);   // not at(0): there is a +1
    expect(r.peek(1, 5, 10)).toBeCloseTo(at(16), 12);
  });

  it("wraps around the end of the table", () => {
    const r = new SpRandom(table(), 0);
    expect(r.peek(1, STREAM_LENGTH - 1)).toBeCloseTo(at(0), 12);
    expect(r.peek(1, 2 * STREAM_LENGTH - 2, 0)).toBeCloseTo(at(STREAM_LENGTH - 1), 12);
  });

  it("scales by max", () => {
    const r = new SpRandom(table(), 0);
    expect(r.peek(10, 0)).toBeCloseTo(at(1) * 10, 12);
  });

  it("rand advances the stream by one draw per call, peek does not", () => {
    const r = new SpRandom(table(), 0);
    expect(r.rand(1)).toBeCloseTo(at(1), 12);
    expect(r.rand(1)).toBeCloseTo(at(2), 12);
    expect(r.peek(1)).toBeCloseTo(at(3), 12);
    expect(r.peek(1)).toBeCloseTo(at(3), 12);   // still the same: peek did not advance
  });

  it("setSeed restarts the stream at the given index", () => {
    const r = new SpRandom(table(), 0);
    r.rand(1);
    r.rand(1);
    r.setSeed(7, 0);
    expect(r.rand(1)).toBeCloseTo(at(8), 12);
  });

  it("randI floors the draw", () => {
    const t = new Float64Array(STREAM_LENGTH).fill(0.99);
    expect(new SpRandom(t, 0).randI(4)).toBe(3);   // 0.99 * 4 = 3.96 -> 3
  });

  it("rrand is the smaller bound plus a draw over the range, in either order", () => {
    const a = new SpRandom(table(), 0).rrand(10, 20);    // at(1) * 10 + 10
    const b = new SpRandom(table(), 0).rrand(20, 10);
    expect(a).toBeCloseTo(10 + at(1) * 10, 12);
    expect(b).toBe(a);
  });

  it("rrand with equal bounds returns the bound and draws nothing", () => {
    const r = new SpRandom(table(), 0);
    expect(r.rrand(5, 5)).toBe(5);
    expect(r.peek(1)).toBeCloseTo(at(1), 12);
  });

  it("rrandI includes both bounds", () => {
    const high = new Float64Array(STREAM_LENGTH).fill(0.9999999);
    expect(new SpRandom(high, 0).rrandI(3, 7)).toBe(7);
    const low = new Float64Array(STREAM_LENGTH).fill(0);
    expect(new SpRandom(low, 0).rrandI(3, 7)).toBe(3);
  });

  it("choose picks element floor(draw * length)", () => {
    const t = new Float64Array(STREAM_LENGTH).fill(0.5);
    expect(new SpRandom(t, 0).choose(["a", "b", "c", "d"])).toBe("c");   // 0.5 * 4 = 2
  });

  it("the same seed and draw order give the same numbers", () => {
    const x = new SpRandom(table(), 42);
    const y = new SpRandom(table(), 42);
    const xs = [x.choose([1, 2, 3]), x.rrand(0, 1), x.rrandI(1, 6)];
    const ys = [y.choose([1, 2, 3]), y.rrand(0, 1), y.rrandI(1, 6)];
    expect(ys).toEqual(xs);
  });
});
