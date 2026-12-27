import { describe, expect, it } from "vitest";
import { inspectorTitle } from "./inspectorTitle";
import { project, sampleTrack, synthTrack } from "../test/builders";

describe("the Inspector's title for the selected track", () => {
  it("a sample track whose name is its sample's name shows it once", () => {
    const p = { ...project([sampleTrack("t", "user:ab", { name: "Stereo pad" })], []), sampleMeta: { "user:ab": { name: "Stereo pad", fileName: "Stereo pad.wav" } } };
    const t = { ...sampleTrack("t", "user:ab"), name: "Stereo pad" };
    expect(inspectorTitle(t, p)).toBe("Stereo pad");
  });

  it("different names show both", () => {
    const p = { ...project([], []), sampleMeta: { "user:ab": { name: "Stereo pad", fileName: "Stereo pad.wav" } } };
    const t = { ...sampleTrack("t", "user:ab"), name: "Pads" };
    expect(inspectorTitle(t, p)).toBe("Pads · Stereo pad");
  });

  it("a synth track whose name is its synth's label shows it once", () => {
    const t = { ...synthTrack("s"), name: "Beep", synth: "beep" };
    expect(inspectorTitle(t, project([], []))).toBe("Beep");
  });
});
