// @vitest-environment jsdom
import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSampleWave } from "./useSampleWave";
import { getEngine } from "../engine/client";
import { loadSampleAudio, type SampleWave } from "../engine/sampleAudio";
import { samplePath } from "../engine/userSamples";

vi.mock("../engine/client", () => ({
  getEngine: vi.fn(),
  getSample: vi.fn(() => ({})),
  onEngineState: vi.fn(() => () => {}),
}));
vi.mock("../engine/sampleAudio", () => ({ loadSampleAudio: vi.fn() }));
vi.mock("../engine/userSamples", () => ({ samplePath: vi.fn() }));

const wave = (duration: number): SampleWave => ({ duration, channels: 1, peaks: [] });
const engine = { info: { paths: { samples: "/samples" } } } as unknown as ReturnType<typeof getEngine>;

beforeEach(() => { vi.mocked(getEngine).mockReturnValue(engine); });
afterEach(() => { vi.clearAllMocks(); });

describe("useSampleWave", () => {
  it("after the sample changes, no render shows the previous sample's wave", async () => {
    vi.mocked(loadSampleAudio).mockResolvedValueOnce(wave(1)).mockReturnValueOnce(new Promise(() => {}));
    const seen: { name: string; kind: string }[] = [];
    const { rerender } = renderHook(({ name }) => { const r = useSampleWave(name); seen.push({ name, kind: r.kind }); return r; }, { initialProps: { name: "bd_haus" } });
    await waitFor(() => expect(seen.at(-1)?.kind).toBe("ready"));
    seen.length = 0;
    rerender({ name: "hat_raw" });
    expect(seen.filter((s) => s.name === "hat_raw" && s.kind === "ready")).toEqual([]);
  });

  it("with no engine, says so and loads nothing", () => {
    vi.mocked(getEngine).mockReturnValue(null);
    const { result } = renderHook(() => useSampleWave("bd_haus"));
    expect(result.current.kind).toBe("engine");
    expect(loadSampleAudio).not.toHaveBeenCalled();
  });

  it("loads the sample from the engine's samples folder and returns it", async () => {
    vi.mocked(loadSampleAudio).mockResolvedValue(wave(1));
    const { result } = renderHook(() => useSampleWave("bd_haus"));
    await waitFor(() => expect(result.current.kind).toBe("ready"));
    expect(loadSampleAudio).toHaveBeenCalledWith("bd_haus", expect.objectContaining({ samplesDir: "/samples" }));
  });

  it("a load that fails shows its message", async () => {
    vi.mocked(loadSampleAudio).mockRejectedValue(new Error("bad audio"));
    const { result } = renderHook(() => useSampleWave("bd_haus"));
    await waitFor(() => expect(result.current).toEqual({ kind: "error", message: "bad audio" }));
  });

  it("a late result for the sample the panel no longer shows is dropped", async () => {
    let answerFirst!: (w: SampleWave) => void;
    vi.mocked(loadSampleAudio)
      .mockImplementationOnce(() => new Promise<SampleWave>((r) => { answerFirst = r; }))
      .mockResolvedValueOnce(wave(2));
    const { result, rerender } = renderHook(({ name }: { name: string }) => useSampleWave(name), { initialProps: { name: "bd_haus" } });
    rerender({ name: "hat_raw" });
    await waitFor(() => expect(result.current).toEqual({ kind: "ready", wave: wave(2) }));
    await act(async () => { answerFirst(wave(1)); });
    expect(result.current).toEqual({ kind: "ready", wave: wave(2) });
  });

  it("an imported sample is read from its library file, and needs no engine", async () => {
    vi.mocked(getEngine).mockReturnValue(null);
    vi.mocked(samplePath).mockResolvedValue("/lib/abc/Kick one.wav");
    vi.mocked(loadSampleAudio).mockResolvedValue(wave(1));
    const { result } = renderHook(() => useSampleWave("user:abc"));
    await waitFor(() => expect(result.current.kind).toBe("ready"));
    expect(samplePath).toHaveBeenCalledWith("user:abc");
    expect(vi.mocked(loadSampleAudio).mock.calls[0][1]).toMatchObject({ path: "/lib/abc/Kick one.wav" });
  });

  it("an imported sample whose file is gone says why", async () => {
    vi.mocked(samplePath).mockRejectedValue(new Error("user:abc is not in the sample library, or its file is missing"));
    const { result } = renderHook(() => useSampleWave("user:abc"));
    await waitFor(() => expect(result.current.kind).toBe("error"));
    expect(result.current).toMatchObject({ message: expect.stringContaining("its file is missing") });
    expect(loadSampleAudio).not.toHaveBeenCalled();
  });
});
