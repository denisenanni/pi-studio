import { describe, expect, it } from "vitest";
import { changeSynth, mainParams, moreParams, paramValue, resetParam, setParam } from "./synthParams";
import { findSynth } from "../data/synths";
import { synthTrack } from "../test/builders";

const prophet = findSynth("prophet")!;
const piano = findSynth("piano")!;

describe("changeSynth", () => {
  it("switches the synth and keeps what the new synth also has", () => {
    const t = synthTrack("t", { synth: "prophet", params: { amp: 0.5, cutoff: 90, res: 0.3 }, rrandParams: { release: [0.2, 0.6] } });
    const patch = changeSynth(t, "tb303");
    expect(patch.synth).toBe("tb303");
    expect(patch.params).toEqual({ amp: 0.5, cutoff: 90, res: 0.3 }); // tb303 has all three
    expect(patch.rrandParams).toEqual({ release: [0.2, 0.6] });
  });
  it("drops parameters the new synth doesn't have (no stale values)", () => {
    expect(piano.params.some((p) => p.key === "res")).toBe(false);
    const t = synthTrack("t", { synth: "prophet", params: { amp: 0.5, res: 0.3 }, rrandParams: { res: [0.1, 0.4] } });
    const patch = changeSynth(t, "piano");
    expect(patch.params).toEqual({ amp: 0.5 });
    expect(patch.rrandParams).toEqual({});
  });
  it("clamps kept values into the new synth's range", () => {
    const t = synthTrack("t", { synth: "prophet", params: { amp: 0.5 }, rrandParams: {} });
    const wild = { ...t, params: { amp: 99 }, rrandParams: { amp: [-5, 99] as [number, number] } };
    const max = findSynth("tb303")!.params.find((p) => p.key === "amp")!.max;
    const patch = changeSynth(wild, "tb303");
    expect(patch.params).toEqual({ amp: max });
    expect(patch.rrandParams).toEqual({ amp: [0, max] });
  });
  it("an unknown synth name keeps the params as they are", () => {
    const t = synthTrack("t", { params: { amp: 0.5 } });
    expect(changeSynth(t, "someday_synth")).toEqual({ synth: "someday_synth", params: { amp: 0.5 }, rrandParams: {} });
  });
});

describe("parameters", () => {
  it("play with the track's value, else the synth's default", () => {
    const t = synthTrack("t", { synth: "prophet", params: { cutoff: 80 } });
    expect(paramValue(t, prophet, "cutoff")).toBe(80);
    expect(paramValue(t, prophet, "res")).toBe(0.7);
  });
  it("set and reset (reset also drops a random range)", () => {
    const t = synthTrack("t", { synth: "prophet", params: { cutoff: 80, amp: 0.5 }, rrandParams: { cutoff: [60, 100] } });
    expect(setParam(t, "res", 0.2).params).toEqual({ cutoff: 80, amp: 0.5, res: 0.2 });
    expect(resetParam(t, "cutoff")).toEqual({ params: { amp: 0.5 }, rrandParams: {} });
  });
  it("main sliders come first in a fixed order; everything else is under More", () => {
    expect(mainParams(prophet).map((p) => p.key)).toEqual(["amp", "pan", "attack", "decay", "sustain", "release", "cutoff", "res"]);
    expect(mainParams(piano).map((p) => p.key)).toEqual(["amp", "pan", "attack", "decay", "sustain", "release"]);
    // chipbass declares sustain before decay: the sliders still come in the same order everywhere
    expect(mainParams(findSynth("chipbass")!).map((p) => p.key)).toEqual(["amp", "pan", "attack", "decay", "sustain", "release"]);
    const more = moreParams(prophet).map((p) => p.key);
    expect(more).toContain("attack_level");
    expect(more.filter((k) => mainParams(prophet).some((m) => m.key === k))).toEqual([]);
    expect(mainParams(prophet).length + moreParams(prophet).length).toBe(prophet.params.length);
  });
});
