import { describe, expect, it } from "vitest";
import { dbToAmp } from "./mixer";

describe("dbToAmp", () => {
  it("maps 0 dB to unity and −6 dB to about half", () => {
    expect(dbToAmp(0)).toBe(1);
    expect(dbToAmp(-6)).toBeCloseTo(0.501, 3);
  });
  it("treats −60 dB and below as silence", () => {
    expect(dbToAmp(-60)).toBe(0);
    expect(dbToAmp(-90)).toBe(0);
    expect(dbToAmp(-59)).toBeGreaterThan(0);
  });
});
