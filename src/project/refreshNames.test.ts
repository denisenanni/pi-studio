import { describe, expect, it } from "vitest";
import { refreshSampleNames } from "./libraryActions";
import { project, sampleTrack } from "../test/builders";

const ID = "user:ab";
const withMeta = (name: string) => ({ ...project([sampleTrack("t", ID)], []), sampleMeta: { [ID]: { name, fileName: "Pad.wav" } } });

describe("a song's sample names when it is opened", () => {
  it("takes the library's name for a sample it plays, and keeps the file name", () => {
    const fresh = refreshSampleNames(withMeta("Old"), [{ id: ID, name: "New" }]);
    expect(fresh.sampleMeta?.[ID]).toEqual({ name: "New", fileName: "Pad.wav" });
  });

  it("returns the same song when no name changed, so opening it is not a change", () => {
    const p = withMeta("Same");
    expect(refreshSampleNames(p, [{ id: ID, name: "Same" }])).toBe(p);
  });

  it("leaves a sample the library does not have as it is", () => {
    const p = withMeta("Kept");
    expect(refreshSampleNames(p, [])).toBe(p);
  });

  it("does not touch a song without imported samples", () => {
    const p = project([sampleTrack("t", "bd_haus")], []);
    expect(refreshSampleNames(p, [{ id: ID, name: "X" }])).toBe(p);
  });
});
