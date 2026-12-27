import { describe, expect, it } from "vitest";
import { trackBadge } from "./trackBadge";
import { project, sampleTrack, synthTrack } from "../test/builders";

const OLD = "user:old";
const p = { ...project([sampleTrack("a", OLD)], []), sampleMeta: { [OLD]: { name: "Kick one", fileName: "Kick one.wav" } } };
const track = p.tracks[0];

describe("the badge on a track header", () => {
  it("a missing sample: its tooltip names the file", () => {
    expect(trackBadge(track, p, new Set(), null)?.title).toMatch(/^"?Kick one\.wav"? is missing/);
  });
  it("a sample whose load failed: the tooltip names the file and the reason", () => {
    expect(trackBadge(track, p, new Set([OLD]), "the file could not be read")?.title)
      .toBe("Kick one.wav could not load: the file could not be read");
  });
  it("a sample the library holds and that loaded: no badge", () => {
    expect(trackBadge(track, p, new Set([OLD]), null)).toBeNull();
  });
  it("before the library has been read, a sample is not known to be missing: no badge", () => {
    expect(trackBadge(track, p, null, null)).toBeNull();
  });
  it("a bundled sample, a synth track: no badge", () => {
    const b = { ...p, tracks: [sampleTrack("c", "bd_haus"), synthTrack("s")] };
    expect(trackBadge(b.tracks[0], b, new Set(), "x")).toBeNull();
    expect(trackBadge(b.tracks[1], b, new Set(), "x")).toBeNull();
  });
});
