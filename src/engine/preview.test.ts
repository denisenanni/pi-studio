import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewLibrarySample, previewSample, stopLibraryPreview } from "./preview";
import { isSampleReady, loadUserSample, sampleProblem } from "./userSamples";
import { notePattern, sampleTrack, project } from "../test/builders";

const sendBundle = vi.fn();
vi.mock("./client", () => ({
  getEngine: () => ({ sendBundle, send: vi.fn() }),
  getNextNodeId: () => 1000,
  getSample: (name: string) => (name.startsWith("user:")
    ? { name, bufnum: 1002, channels: 2, frames: 44100, sample_rate: 44100 }
    : { name: "bd_haus", bufnum: 7, channels: 1, frames: 44100, sample_rate: 44100 }),
  samplePlayerFor: () => "sonic-pi-basic_mono_player",
}));
vi.mock("./userSamples", () => ({ loadUserSample: vi.fn(async () => {}), isSampleReady: vi.fn(() => true), sampleProblem: vi.fn(() => undefined) }));
vi.mock("./mixer", () => ({
  syncMixer: () => {},
  trackNodes: () => ({ synthGroup: 2, bus: 18 }),
  previewTarget: () => ({ group: 5, bus: 19 }),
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

describe("library preview of an imported sample: it loads first, and only the newest click plays", () => {
  const user = "user:abc";
  const played = () => sendBundle.mock.calls.filter((c) => (c[0] as { args: unknown[] }[])[0].args.includes(1002)).length;
  const flush = () => new Promise((r) => setTimeout(r, 0));
  let release: () => void = () => {};
  beforeEach(() => {
    vi.mocked(loadUserSample).mockReset();
    vi.mocked(loadUserSample).mockImplementation(() => new Promise<void>((r) => { release = r; }));
  });

  it("plays once the sample has loaded", async () => {
    previewLibrarySample(user);
    expect(played()).toBe(0);
    release();
    await flush();
    expect(loadUserSample).toHaveBeenCalledWith(user);
    expect(played()).toBe(1);
  });

  it("a sample that failed to load plays nothing and says why", async () => {
    vi.mocked(isSampleReady).mockReturnValue(false);
    vi.mocked(sampleProblem).mockReturnValue("Kick one.wav is missing from the library");
    const onFailure = vi.fn();
    previewLibrarySample(user, onFailure);
    release();
    await flush();
    expect(played()).toBe(0);
    expect(onFailure).toHaveBeenCalledWith("Kick one.wav is missing from the library");
    vi.mocked(isSampleReady).mockReturnValue(true);
  });

  it("a later click (another sample) while it loads: the first one plays nothing", async () => {
    previewLibrarySample(user);
    previewLibrarySample("bd_haus");
    release();
    await flush();
    expect(played()).toBe(0);
    const last = sendBundle.mock.calls.at(-1)![0] as { args: unknown[] }[];
    expect(last.at(-1)).toMatchObject({ args: expect.arrayContaining(["sonic-pi-basic_mono_player"]) });
  });

  it("Stop while it loads: it plays nothing", async () => {
    previewLibrarySample(user);
    stopLibraryPreview();
    release();
    await flush();
    expect(played()).toBe(0);
  });
});
