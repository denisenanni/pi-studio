import { describe, expect, it } from "vitest";
import { rateControl, rateValue, RATE_MAX, RATE_MIN } from "./sampleRate";

describe("S3: the Rate control: speed shown positive, Reverse negates the stored rate", () => {
  it("the default speed 1 forward is no rate at all (left out of the message and the export)", () => {
    expect(rateValue(1, false)).toBeUndefined();
  });

  it("a speed is stored as is; Reverse stores it negative", () => {
    expect(rateValue(2, false)).toBe(2);
    expect(rateValue(2, true)).toBe(-2);
    expect(rateValue(1, true)).toBe(-1);
  });

  it("the speed is kept in 0.01–8 (never 0, which Sonic Pi refuses)", () => {
    expect(rateValue(0, false)).toBe(RATE_MIN);
    expect(rateValue(-3, false)).toBe(RATE_MIN);
    expect(rateValue(9, true)).toBe(-RATE_MAX);
  });

  it("the Inspector reads a stored rate back: an absent rate is 1 forward; a negative one is reversed", () => {
    expect(rateControl(undefined)).toEqual({ speed: 1, reverse: false });
    expect(rateControl(0.5)).toEqual({ speed: 0.5, reverse: false });
    expect(rateControl(-0.5)).toEqual({ speed: 0.5, reverse: true });
  });

  it("what the control shows and writes round-trips", () => {
    for (const [speed, reverse] of [[1, false], [2.5, false], [0.25, true], [8, true]] as const) {
      const v = rateValue(speed, reverse);
      expect(rateControl(v)).toEqual({ speed, reverse });
    }
  });
});

describe("S3: an empty or invalid speed entry is 1", () => {
  it("NaN (an empty number box) is speed 1", () => {
    expect(rateValue(Number.NaN, false)).toBeUndefined();
    expect(rateValue(Number.NaN, true)).toBe(-1);
  });
});

describe("S3: a stored rate outside the range shows as the range's end", () => {
  it("what is shown is what a write would store", () => {
    expect(rateControl(20)).toEqual({ speed: RATE_MAX, reverse: false });
    expect(rateControl(-0.005)).toEqual({ speed: RATE_MIN, reverse: true });
  });
});
