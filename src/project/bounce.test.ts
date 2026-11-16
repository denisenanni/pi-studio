import { describe, expect, it, vi } from "vitest";
import { applyBounceEvent, bounceRange, exportAudio, wavPath, type ExportAudioDeps } from "./bounce";
import { notePattern, project, region, synthTrack } from "../test/builders";

const song = (over = {}) =>
  project([synthTrack("t1")], [region("r1", "t1", 1, 2, notePattern(2, [])), region("r2", "t1", 4, 4, notePattern(4, []))], over);

describe("bounceRange", () => {
  it("uses the cycle range when the cycle is on", () => {
    expect(bounceRange(song({ cycle: { on: true, startBar: 2, endBar: 4 } }))).toEqual([2, 4]);
  });
  it("uses bar 1 → end of the last region when the cycle is off", () => {
    expect(bounceRange(song({ cycle: { on: false, startBar: 2, endBar: 4 } }))).toEqual([0, 8]);
  });
  it("ignores an empty cycle range", () => {
    expect(bounceRange(song({ cycle: { on: true, startBar: 3, endBar: 3 } }))).toEqual([0, 8]);
  });
  it("is null for a song without regions", () => {
    expect(bounceRange(project([synthTrack("t1")], []))).toBeNull();
  });
});

describe("wavPath", () => {
  it("adds .wav when missing", () => expect(wavPath("/x/My Song")).toBe("/x/My Song.wav"));
  it("keeps an existing extension, any case", () => {
    expect(wavPath("/x/a.wav")).toBe("/x/a.wav");
    expect(wavPath("/x/a.WAV")).toBe("/x/a.WAV");
  });
});

function deps(over: Partial<ExportAudioDeps> = {}) {
  const calls: string[] = [];
  const d: ExportAudioDeps = {
    project: song({ cycle: { on: true, startBar: 2, endBar: 4 } }),
    pickPath: vi.fn(async () => { calls.push("dialog"); return "/Users/me/Desktop/take"; }),
    beforeBounce: vi.fn(() => { calls.push("before"); }),
    start: vi.fn(async () => { calls.push("start"); }),
    onStarted: vi.fn(() => { calls.push("started"); }),
    onMessage: vi.fn(),
    ...over,
  };
  return { d, calls };
}

describe("exportAudio", () => {
  it("dialog → stop transport → start → overlay, with the range and a .wav path", async () => {
    const { d, calls } = deps();
    await exportAudio(d);
    expect(calls).toEqual(["dialog", "before", "start", "started"]);
    expect(d.start).toHaveBeenCalledWith("/Users/me/Desktop/take.wav", 2, 4, d.project);
    expect(d.onStarted).toHaveBeenCalledWith("take.wav");
    expect(d.onMessage).not.toHaveBeenCalled();
  });
  it("does nothing when the dialog is cancelled", async () => {
    const { d, calls } = deps({ pickPath: vi.fn(async () => null) });
    await exportAudio(d);
    expect(calls).toEqual([]);
    expect(d.beforeBounce).not.toHaveBeenCalled();
    expect(d.start).not.toHaveBeenCalled();
  });
  it("says so and opens no dialog when there is nothing to bounce", async () => {
    const { d } = deps({ project: project([synthTrack("t1")], []) });
    await exportAudio(d);
    expect(d.pickPath).not.toHaveBeenCalled();
    expect(d.onMessage).toHaveBeenCalledWith("Nothing to bounce: the song has no regions");
  });
  it("reports a failed start as an error and shows no overlay", async () => {
    const { d } = deps({ start: vi.fn(async () => { throw new Error("engine not running"); }) });
    await exportAudio(d);
    expect(d.onStarted).not.toHaveBeenCalled();
    expect(d.onMessage).toHaveBeenCalledWith("Bounce failed: engine not running", true);
  });
});

describe("applyBounceEvent", () => {
  const open = { name: "take.wav", seconds: 0, total: 0 };
  const done = { state: "done" as const, path: "/x/take.wav", seconds: 75.9, late: 0, peak: 0.5 };

  it("progress updates the overlay", () => {
    expect(applyBounceEvent(open, { state: "progress", seconds: 3, totalSeconds: 16 })).toEqual({ overlay: { name: "take.wav", seconds: 3, total: 16 } });
  });
  it("progress without an overlay stays closed", () => {
    expect(applyBounceEvent(null, { state: "progress", seconds: 3, totalSeconds: 16 })).toEqual({ overlay: null });
  });
  it("done closes the overlay with a plain message", () => {
    expect(applyBounceEvent(open, done)).toEqual({ overlay: null, toast: { text: "Bounced take.wav (1:15)", error: false } });
  });
  it("cancel and error close the overlay", () => {
    expect(applyBounceEvent(open, { state: "cancelled" })).toEqual({ overlay: null, toast: { text: "Bounce cancelled", error: false } });
    expect(applyBounceEvent(open, { state: "error", message: "disk full" })).toEqual({ overlay: null, toast: { text: "Bounce failed: disk full", error: true } });
  });
  it("warns about timing glitches (singular / plural)", () => {
    const one = applyBounceEvent(open, { ...done, late: 1 }).toast!;
    expect(one.error).toBe(true);
    expect(one.ms).toBe(12000);
    expect(one.text).toContain("1 timing glitch during");
    expect(applyBounceEvent(open, { ...done, late: 3 }).toast!.text).toContain("3 timing glitches during");
  });
  it("warns about clipping at peak ≥ 0 dBFS, not below", () => {
    const clip = applyBounceEvent(open, { ...done, peak: 1 }).toast!;
    expect(clip.error).toBe(true);
    expect(clip.text).toContain("the mix clipped (peak 0.0 dB)");
    expect(applyBounceEvent(open, { ...done, peak: 0.999 }).toast!.error).toBe(false);
  });
});
