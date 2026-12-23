import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewSample } from "./preview";
import { notePattern, sampleTrack, project } from "../test/builders";

const sendBundle = vi.fn();
vi.mock("./client", () => ({
  getEngine: () => ({ sendBundle }),
  getNextNodeId: () => 1000,
  getSample: () => ({ name: "bd_haus", bufnum: 7, channels: 1, frames: 44100, sample_rate: 44100 }),
  samplePlayerFor: () => "sonic-pi-basic_mono_player",
}));
vi.mock("./mixer", () => ({
  syncMixer: () => {},
  trackNodes: () => ({ synthGroup: 2, bus: 18 }),
  previewTarget: () => undefined,
}));

/** The synth name and the options the click sent (the /s_new arguments after the node and group). */
function sent(): { synthdef: string; opts: Record<string, unknown> } {
  const msg = sendBundle.mock.calls.at(-1)![0][0] as { args: unknown[] };
  const [synthdef, , , , ...rest] = msg.args;
  const opts: Record<string, unknown> = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i] as string] = rest[i + 1];
  return { synthdef: synthdef as string, opts };
}

const p = project([], []);
beforeEach(() => sendBundle.mockClear());

describe("preview: the click sounds like a hit of the track", () => {
  it("a reversed track with a random rate clicks backwards (the sign of the draw)", () => {
    const t = sampleTrack("k", "bd_haus", { params: { rate: -0.5 }, rrandParams: { rate: [0.8, 1.2] }, stretch: false });
    previewSample(p, t, {}, notePattern(1, []), 0);
    expect(sent().opts.rate).toBe(-1);
  });

  it("a fixed reversed rate is clicked as it plays", () => {
    const t = sampleTrack("k", "bd_haus", { params: { rate: -0.5 }, stretch: false });
    previewSample(p, t, {}, notePattern(1, []), 0);
    expect(sent().opts.rate).toBe(-0.5);
  });

  it("a random range on a step's own start picks the complex player, as that hit would", () => {
    const pattern = notePattern(1, []);
    pattern.stepRrandParams[3] = { start: [0.1, 0.2] };
    const t = sampleTrack("k", "bd_haus", { stretch: false });
    previewSample(p, t, {}, pattern, 3);
    expect(sent().synthdef).toBe("sonic-pi-mono_player");
  });

  it("the same range on another step does not change this step's click", () => {
    const pattern = notePattern(1, []);
    pattern.stepRrandParams[3] = { start: [0.1, 0.2] };
    const t = sampleTrack("k", "bd_haus", { stretch: false });
    previewSample(p, t, {}, pattern, 0);
    expect(sent().synthdef).toBe("sonic-pi-basic_mono_player");
  });
});
