import { describe, expect, it } from "vitest";
import { swapInstrument } from "./dropDefaults";
import { sampleTrack, synthTrack } from "../test/builders";

describe("dropping a Library instrument onto a track", () => {
  it("switches the synth like the Inspector does: no stale params from the old synth", () => {
    const t = synthTrack("t", { synth: "prophet", params: { cutoff: 90, res: 0.3, amp: 0.5 }, rrandParams: { res: [0.1, 0.4] } });
    expect(swapInstrument(t, "synth", "piano")).toEqual({ synth: "piano", params: { amp: 0.5 }, rrandParams: {} });
  });
  it("swaps the sample of a sample track", () => {
    expect(swapInstrument(sampleTrack("s", "bd_haus"), "sample", "sn_dub")).toEqual({ sample: "sn_dub" });
  });
});
