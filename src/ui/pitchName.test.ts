import { describe, expect, it } from "vitest";
import { midiName } from "./pitchName";

describe("midiName", () => {
  it("names a whole pitch as before (60 is C4)", () => {
    expect(midiName(60)).toBe("C4");
    expect(midiName(61)).toBe("C♯4");
  });
  it("names a fractional pitch by its nearest note and the cents off it", () => {
    expect(midiName(53.123456789)).toBe("F3 +12¢");
    expect(midiName(59.75)).toBe("C4 −25¢");
  });
  it("a fraction that rounds to a whole note is named as that note", () => {
    expect(midiName(53.9999)).toBe("F♯3");
  });
});
