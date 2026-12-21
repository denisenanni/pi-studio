import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauri } from "../test/tauri";
import { sampleTrack, synthTrack } from "../test/builders";
import type { Project } from "../project/types";
import { midiSetTarget } from "./midi";
import { trackNodes } from "./mixer";

// The mixer nodes of each track (what scsynth knows the track by). A track without nodes is not playable yet.
vi.mock("./mixer", () => ({
  syncMixer: vi.fn(),
  trackNodes: vi.fn(),
}));
// A sample's buffer and the player that plays it.
vi.mock("./client", () => ({
  getSample: vi.fn(() => ({ bufnum: 7 })),
  samplePlayerFor: vi.fn(() => "sonic-pi-sample-player"),
}));

const project = { bpm: 120, tracks: [], regions: [] } as unknown as Project;

/** Mixer nodes for every track id except those in `missing`. */
function nodesFor(...missing: string[]) {
  vi.mocked(trackNodes).mockImplementation((id: string) =>
    missing.includes(id) ? undefined : { synthGroup: id === "hats" ? 11 : 12, bus: id === "hats" ? 20 : 21 } as never);
}

describe("midiSetTarget", () => {
  beforeEach(() => { tauri.reset(); nodesFor(); });

  it("sends one target for each armed track, so a key plays all of them", () => {
    const hats = synthTrack("hats", { synth: "beep" });
    const lead = synthTrack("lead", { synth: "tb303" });
    midiSetTarget(project, [hats, lead]);
    const [call] = tauri.callsTo("midi_set_target");
    const targets = call.targets as Array<{ synthdef: string; group: number; bus: number }>;
    expect(targets.map((t) => [t.synthdef, t.group, t.bus])).toEqual([
      ["sonic-pi-beep", 11, 20],
      ["sonic-pi-tb303", 12, 21],
    ]);
  });

  it("sends no targets during a bounce (nothing plays into the take)", () => {
    midiSetTarget(project, []);
    expect(tauri.callsTo("midi_set_target")).toEqual([{ targets: [] }]);
  });

  it("leaves out a track that is not ready, and the other armed tracks still play", () => {
    nodesFor("lead");
    midiSetTarget(project, [synthTrack("hats", { synth: "beep" }), synthTrack("lead", { synth: "tb303" })]);
    const targets = tauri.callsTo("midi_set_target")[0].targets as Array<{ synthdef: string }>;
    expect(targets.map((t) => t.synthdef)).toEqual(["sonic-pi-beep"]);
  });

  it("a sample track plays through the sample player, on its buffer", () => {
    midiSetTarget(project, [sampleTrack("kick", "bd_haus")]);
    const [target] = tauri.callsTo("midi_set_target")[0].targets as Array<{ synthdef: string; bufnum: number | null }>;
    expect(target.synthdef).toBe("sonic-pi-sample-player");
    expect(target.bufnum).toBe(7);
  });
});
