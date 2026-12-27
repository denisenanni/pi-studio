import { describe, expect, it } from "vitest";
import { bucketPeaks } from "./waveform";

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
