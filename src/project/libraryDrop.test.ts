import { describe, expect, it, vi } from "vitest";
import { libraryDropActions } from "./dropDefaults";
import { project, sampleTrack } from "../test/builders";

vi.mock("../engine/libraryApi", () => ({
  librarySamples: () => [{ id: "user:ab", name: "Loop", file_name: "Loop.wav", bytes: 1, facts: { channels: 2, frames: 44100 * 5, sample_rate: 44100 } }],
}));

const song = project([], []);
const kick = { kind: "sample" as const, name: "user:ab", label: "Kick one", fileName: "Kick one.wav" };

describe("what a library drop does to the song", () => {
  it("an imported sample dropped on empty space: the song stores its name, and the new track has that name", () => {
    const acts = libraryDropActions(kick, { track: null, bar: 0 }, song);
    expect(acts[0]).toEqual({ type: "setSampleMeta", id: "user:ab", meta: { name: "Kick one", fileName: "Kick one.wav" } });
    const add = acts.find((a) => a.type === "addTrack");
    expect(add).toMatchObject({ type: "addTrack", track: { name: "Kick one", kind: "sample", sample: "user:ab" } });
  });

  it("an imported sample dropped on a sample track: the song stores its name, and the track plays it", () => {
    const track = sampleTrack("t", "bd_haus");
    const acts = libraryDropActions(kick, { track, bar: 0 }, song);
    expect(acts[0]).toMatchObject({ type: "setSampleMeta", id: "user:ab" });
    expect(acts).toContainEqual({ type: "updateTrack", trackId: "t", patch: { sample: "user:ab" } });
    expect(acts).toContainEqual({ type: "selectTrack", trackId: "t" });
  });

  it("replacing a sample keeps the track's own name (only a new track takes the sample's name)", () => {
    const track = { ...sampleTrack("t", "bd_haus"), name: "Kick" };
    const acts = libraryDropActions(kick, { track, bar: 0 }, song);
    expect(acts).toContainEqual({ type: "updateTrack", trackId: "t", patch: { sample: "user:ab" } });
  });

  it("a bundled sample stores no name", () => {
    const acts = libraryDropActions({ kind: "sample", name: "bd_haus", label: "bd_haus" }, { track: null, bar: 0 }, song);
    expect(acts.some((a) => a.type === "setSampleMeta")).toBe(false);
    expect(acts.find((a) => a.type === "addTrack")).toMatchObject({ track: { name: "bd_haus", sample: "bd_haus" } });
  });

  it("an imported loop gets a region as long as the file, though the engine has not loaded it yet", () => {
    const acts = libraryDropActions(kick, { track: null, bar: 0 }, song);
    const add = acts.find((a) => a.type === "addTrack") as { region: { pattern: { bars: number } } };
    expect(add.region.pattern.bars).toBe(3); // 5 s at 120 bpm, 4/4 = 2 s a bar: 2.5 rounds to 3
  });
});
