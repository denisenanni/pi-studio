// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearSampleAudio, loadSampleAudio, LOAD_TIMEOUT_MS, PEAK_BUCKETS, type Decoded, type SampleAudioDeps } from "./sampleAudio";
import { tauri } from "../test/tauri";

const DIR = "/app/samples";
const decoded = (n = 4): Decoded => ({ channels: [new Float32Array(n)], sampleRate: 44100, duration: n / 44100 });
const bytes = () => new Uint8Array([1, 2, 3]);

function deps(over: Partial<SampleAudioDeps> = {}): SampleAudioDeps {
  return { samplesDir: DIR, known: () => true, read: vi.fn(async () => bytes()), decode: vi.fn(async () => decoded()), ...over };
}

beforeEach(() => { clearSampleAudio(); vi.useRealTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("loadSampleAudio", () => {
  it("reads the bundled FLAC by its path and decodes it", async () => {
    const d = deps();
    const out = await loadSampleAudio("loop_amen", d);
    expect(d.read).toHaveBeenCalledWith(`${DIR}/loop_amen.flac`);
    expect(out.duration).toBeCloseTo(4 / 44100, 9);
  });

  it("an unknown sample name is refused without reading anything", async () => {
    const d = deps({ known: () => false });
    await expect(loadSampleAudio("nope", d)).rejects.toThrow("nope is not in the engine's samples");
    expect(d.read).not.toHaveBeenCalled();
  });

  it("concurrent calls share one load", async () => {
    const d = deps();
    const [a, b] = await Promise.all([loadSampleAudio("bd_haus", d), loadSampleAudio("bd_haus", d)]);
    expect(a).toBe(b);
    expect(d.read).toHaveBeenCalledTimes(1);
  });

  it("a read failure is an error, and the next call tries again", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("could not read")).mockResolvedValue(bytes());
    const d = deps({ read });
    await expect(loadSampleAudio("bd_haus", d)).rejects.toThrow("could not read");
    await expect(loadSampleAudio("bd_haus", d)).resolves.toBeDefined();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a decode that rejects is an error and is not kept", async () => {
    const decode = vi.fn().mockRejectedValueOnce(new Error("bad audio")).mockResolvedValue(decoded());
    const d = deps({ decode });
    await expect(loadSampleAudio("bd_haus", d)).rejects.toThrow("bad audio");
    await expect(loadSampleAudio("bd_haus", d)).resolves.toBeDefined();
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("a late decode still resolves before the timeout", async () => {
    vi.useFakeTimers();
    const decode = vi.fn(() => new Promise<Decoded>((r) => setTimeout(() => r(decoded()), 9_000)));
    const p = loadSampleAudio("bd_haus", deps({ decode }));
    await vi.advanceTimersByTimeAsync(9_500);
    await expect(p).resolves.toBeDefined();
  });

  it("a decode that never answers fails at the timeout, and is not kept", async () => {
    vi.useFakeTimers();
    const decode = vi.fn(() => new Promise<Decoded>(() => {}));
    const d = deps({ decode });
    const p = loadSampleAudio("bd_haus", d);
    const failed = expect(p).rejects.toThrow(`loading took more than ${LOAD_TIMEOUT_MS / 1000} s`);
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    await failed;
    decode.mockResolvedValueOnce(decoded());
    await expect(loadSampleAudio("bd_haus", d)).resolves.toBeDefined();
  });

  it("an answer that arrives after the timeout does not change the failed call", async () => {
    vi.useFakeTimers();
    let answer!: (d: Decoded) => void;
    const decode = vi.fn(() => new Promise<Decoded>((r) => { answer = r; }));
    const p = loadSampleAudio("bd_haus", deps({ decode }));
    const failed = expect(p).rejects.toThrow("took more than");
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    await failed;
    answer(decoded(8));
    await Promise.resolve();
    await expect(p).rejects.toThrow("took more than");
  });

  it("the cache holds peaks, duration and channel count, not the decoded audio", async () => {
    const big = { channels: [new Float32Array(100_000), new Float32Array(100_000)], sampleRate: 44100, duration: 100_000 / 44100 };
    const d = deps({ decode: vi.fn(async () => big) });
    const out = await loadSampleAudio("loop_amen", d);
    expect(out.channels).toBe(2);
    expect(out.duration).toBe(big.duration);
    // The only typed arrays kept are the peaks: min and max per channel, PEAK_BUCKETS each.
    const held = out.peaks.reduce((n, p) => n + p.min.byteLength + p.max.byteLength, 0);
    expect(held).toBe(2 * 2 * PEAK_BUCKETS * 4);
    expect(out.peaks.some((p) => p.min.buffer === big.channels[0].buffer || p.max.buffer === big.channels[1].buffer)).toBe(false);
    // The second call gets the same cached object, so nothing is decoded again.
    expect(await loadSampleAudio("loop_amen", d)).toBe(out);
    expect(d.decode).toHaveBeenCalledTimes(1);
  });

  it("the default read goes through read_binary_file with the path", async () => {
    tauri.reset();
    // The backend answers with raw bytes, as an ArrayBuffer (read_binary_file returns a raw response).
    tauri.handlers.read_binary_file = () => new Uint8Array([7, 8]).buffer;
    const decode = vi.fn(async () => decoded());
    await loadSampleAudio("bd_haus", { samplesDir: DIR, known: () => true, decode });
    expect(tauri.callsTo("read_binary_file")).toEqual([{ path: `${DIR}/bd_haus.flac` }]);
    expect(Array.from(new Uint8Array((decode.mock.calls[0] as unknown as [ArrayBuffer])[0]))).toEqual([7, 8]);
  });
});
