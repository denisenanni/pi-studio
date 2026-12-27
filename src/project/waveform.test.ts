import { describe, expect, it } from "vitest";
import { bucketPeaks, columnPeaks } from "./waveform";

const f = (...v: number[]) => Float32Array.from(v);

describe("bucketPeaks", () => {
  it("takes the min and max of each run of frames", () => {
    const p = bucketPeaks(f(0.5, -1, 0.25, 0.75), 2);
    expect(Array.from(p.min)).toEqual([-1, 0.25]);
    expect(Array.from(p.max)).toEqual([0.5, 0.75]);
  });

  it("covers every frame exactly once when the count does not divide", () => {
    const samples = f(...Array.from({ length: 10 }, (_, i) => i / 10));
    const p = bucketPeaks(samples, 3);
    // Runs of 3, 3 and 4 frames: the highest frame of each run ends the max.
    expect(Array.from(p.max)).toEqual([Math.fround(0.2), Math.fround(0.5), Math.fround(0.9)]);
    expect(Array.from(p.min)).toEqual([0, Math.fround(0.3), Math.fround(0.6)]);
  });

  it("a sample shorter than the bucket count repeats its frames", () => {
    // 2 frames in 4 buckets: frame 0 fills the first two buckets, frame 1 the last two.
    const p = bucketPeaks(f(0.5, -0.5), 4);
    expect(Array.from(p.max)).toEqual([0.5, 0.5, -0.5, -0.5]);
    expect(Array.from(p.min)).toEqual([0.5, 0.5, -0.5, -0.5]);
  });

  it("a fractional bucket count is the whole count below it, not a different split", () => {
    const samples = f(1, 2, 3, 4);
    expect(bucketPeaks(samples, 2.5)).toEqual(bucketPeaks(samples, 2));
  });

  it("empty input and no buckets give zeros, not an error", () => {
    expect(Array.from(bucketPeaks(new Float32Array(0), 3).max)).toEqual([0, 0, 0]);
    expect(bucketPeaks(f(1), 0).max.length).toBe(0);
  });

  it("a silent channel gives zero peaks", () => {
    const p = bucketPeaks(new Float32Array(100), 5);
    expect(Array.from(p.min).every((v) => v === 0) && Array.from(p.max).every((v) => v === 0)).toBe(true);
  });
});

describe("columnPeaks", () => {
  it("merges neighbouring buckets: the min of the mins and the max of the maxes", () => {
    const b = bucketPeaks(f(0.5, -1, 0.25, 0.75, -0.25, 0.1, 0.9, -0.9), 4);
    const c = columnPeaks(b, 2);
    expect(Array.from(c.min)).toEqual([-1, Math.fround(-0.9)]);
    expect(Array.from(c.max)).toEqual([0.75, Math.fround(0.9)]);
  });

  it("one column is the whole channel's extremes", () => {
    const c = columnPeaks(bucketPeaks(f(0.5, -1, 0.25, 0.75), 4), 1);
    expect(Array.from(c.min)).toEqual([-1]);
    expect(Array.from(c.max)).toEqual([0.75]);
  });

  it("more columns than buckets repeats the buckets", () => {
    const c = columnPeaks(bucketPeaks(f(0.5, -0.5), 2), 4);
    expect(Array.from(c.max)).toEqual([0.5, 0.5, -0.5, -0.5]);
  });

  it("merging keeps the extremes: no column is narrower than the samples it covers", () => {
    const samples = f(...Array.from({ length: 1000 }, (_, i) => Math.sin(i / 7)));
    const full = bucketPeaks(samples, 512);
    const c = columnPeaks(full, 100);
    expect(Math.max(...Array.from(c.max))).toBeCloseTo(Math.max(...Array.from(samples)), 6);
    expect(Math.min(...Array.from(c.min))).toBeCloseTo(Math.min(...Array.from(samples)), 6);
  });
});
