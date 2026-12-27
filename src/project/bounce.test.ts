import { describe, expect, it, vi } from "vitest";
import { applyBounceEvent, bounceRange, bounceStatusText, exportAudio, overlayGuard, wavPath, type ExportAudioDeps } from "./bounce";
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
    currentProject: () => d.project,
    busyReason: vi.fn(async () => null),
    pickPath: vi.fn(async () => { calls.push("dialog"); return "/Users/me/Desktop/take"; }),
    beforeBounce: vi.fn(() => { calls.push("before"); }),
    start: vi.fn(async () => { calls.push("start"); }),
    onStarted: vi.fn(() => { calls.push("started"); }),
    onStartFailed: vi.fn(() => { calls.push("failed"); }),
    onMessage: vi.fn(),
    codeNotices: vi.fn(async () => []),
    confirmNotices: vi.fn(async () => true),
    ...over,
  };
  return { d, calls };
}

describe("exportAudio: code regions that will not play in full", () => {
  it("asks first, and stops before the save dialog when the user cancels", async () => {
    const { d, calls } = deps({ codeNotices: vi.fn(async () => ["c1, pass 2: boom"]), confirmNotices: vi.fn(async () => false) });
    await exportAudio(d);
    expect(d.confirmNotices).toHaveBeenCalledWith(["c1, pass 2: boom"]);
    expect(calls).toEqual([]);   // no save dialog, nothing started
  });

  it("records anyway when the user continues", async () => {
    const { d, calls } = deps({ codeNotices: vi.fn(async () => ["c1, pass 2: boom"]), confirmNotices: vi.fn(async () => true) });
    await exportAudio(d);
    expect(calls).toEqual(["dialog", "before", "started", "start"]);
  });

  it("asks nothing when no code region has a problem", async () => {
    const { d } = deps();
    await exportAudio(d);
    expect(d.confirmNotices).not.toHaveBeenCalled();
  });

  it("a table that cannot load stops the export with its message", async () => {
    const { d, calls } = deps({ codeNotices: vi.fn(async () => { throw new Error("random table missing"); }) });
    await exportAudio(d);
    expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/Bounce failed: random table missing/), true);
    expect(calls).toEqual([]);
  });
});

describe("exportAudio", () => {
  it("dialog → stop transport → overlay → start, with the range and a .wav path", async () => {
    // The overlay opens first: the engine answers at once and reports everything (even a failed
    // open) as events, which could otherwise arrive before the overlay exists.
    const { d, calls } = deps();
    await exportAudio(d);
    expect(calls).toEqual(["dialog", "before", "started", "start"]);
    expect(d.start).toHaveBeenCalledWith("/Users/me/Desktop/take.wav", 2, 4, expect.any(Function));
    const [, , , currentProject] = vi.mocked(d.start).mock.calls[0];
    expect(currentProject()).toBe(d.project);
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
  it("leaves a running bounce alone: no dialog, its overlay stays (File ▸ Export isn't blocked by the overlay)", async () => {
    const { d, calls } = deps({ busyReason: vi.fn(async () => "A bounce is already running: wait for it to finish or cancel it first") });
    await exportAudio(d);
    expect(calls).toEqual([]);
    expect(d.onStarted).not.toHaveBeenCalled();
    expect(d.onStartFailed).not.toHaveBeenCalled();
    expect(d.onMessage).toHaveBeenCalledWith("A bounce is already running: wait for it to finish or cancel it first");
  });
  it("says a cancelled bounce is still closing before opening the save dialog", async () => {
    const { d, calls } = deps({ busyReason: vi.fn(async () => "The cancelled bounce is still closing its file — try again in a moment") });
    await exportAudio(d);
    expect(calls).toEqual([]);
    expect(d.onMessage).toHaveBeenCalledWith("The cancelled bounce is still closing its file — try again in a moment");
  });
  it("two Export triggers at the same instant open one dialog and start one bounce", async () => {
    let pick!: (p: string | null) => void;
    const { d, calls } = deps({ pickPath: vi.fn(() => { calls.push("dialog"); return new Promise<string | null>((r) => { pick = r; }); }) });
    const first = exportAudio(d);
    const second = exportAudio(d); // menu + shortcut firing together
    await second;
    await vi.waitFor(() => expect(d.pickPath).toHaveBeenCalled()); // the first flow reaches its dialog after a few steps
    pick("/Users/me/Desktop/take");
    await first;
    expect(calls).toEqual(["dialog", "before", "started", "start"]);
  });
  it("a cancelled dialog or a failed start doesn't block the next export", async () => {
    const cancelled = deps({ pickPath: vi.fn(async () => null) });
    await exportAudio(cancelled.d);
    const failing = deps({ start: vi.fn(async () => { throw new Error("engine not running"); }) });
    await exportAudio(failing.d);
    const { d, calls } = deps();
    await exportAudio(d);
    expect(calls).toEqual(["dialog", "before", "started", "start"]);
  });
  it("reports a failed busy check instead of silently doing nothing", async () => {
    const { d, calls } = deps({ busyReason: vi.fn(async () => { throw new Error("command bounce_busy not found"); }) });
    await exportAudio(d);
    expect(calls).toEqual([]);
    expect(d.onMessage).toHaveBeenCalledWith("Bounce failed: command bounce_busy not found", true);
  });
  it("says so and opens no dialog when there is nothing to bounce", async () => {
    const { d } = deps({ project: project([synthTrack("t1")], []) });
    await exportAudio(d);
    expect(d.pickPath).not.toHaveBeenCalled();
    expect(d.onMessage).toHaveBeenCalledWith("Nothing to bounce: the song has no regions");
  });
  it("a rejected start closes the overlay again and reports the error", async () => {
    const { d, calls } = deps({ start: vi.fn(async () => { calls.push("start"); throw new Error("engine not running"); }) });
    await exportAudio(d);
    expect(calls).toEqual(["dialog", "before", "started", "start", "failed"]);
    expect(d.onMessage).toHaveBeenCalledWith("Bounce failed: engine not running", true);
  });
});

describe("bounceStatusText", () => {
  it("says Preparing… until the engine reports the length (file opening, possibly slow)", () => {
    expect(bounceStatusText(0, 0)).toBe("Preparing…");
  });
  it("shows the time while the song plays, then the ring-out", () => {
    expect(bounceStatusText(65, 120)).toBe("1:05 / 2:00");
    expect(bounceStatusText(120, 120)).toBe("Letting effects ring out…");
  });
});

describe("applyBounceEvent", () => {
  const open = { name: "take.wav", seconds: 0, total: 0 };
  const done = { state: "done" as const, path: "/x/take.wav", seconds: 75.9, late: 0, peak: 0.5, lostSeconds: 0 };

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
  it("warns when audio went missing (skipped audio callbacks)", () => {
    const lost = applyBounceEvent(open, { ...done, lostSeconds: 0.24 }).toast!;
    expect(lost.error).toBe(true);
    expect(lost.ms).toBe(12000);
    expect(lost.text).toBe("Bounced take.wav (1:15). Warning: 0.24 s of audio went missing (the computer was too busy): bounce again with fewer apps running.");
  });
  it("lists lost audio next to timing glitches", () => {
    const both = applyBounceEvent(open, { ...done, late: 2, lostSeconds: 1.5 }).toast!.text;
    expect(both).toContain("2 timing glitches during");
    expect(both).toContain("1.50 s of audio went missing");
  });
  it("warns about clipping at peak ≥ 0 dBFS, not below", () => {
    const clip = applyBounceEvent(open, { ...done, peak: 1 }).toast!;
    expect(clip.error).toBe(true);
    expect(clip.text).toContain("the mix clipped (peak 0.0 dB)");
    expect(applyBounceEvent(open, { ...done, peak: 0.999 }).toast!.error).toBe(false);
  });
});

describe("overlayGuard", () => {
  it("is active from the moment the overlay opens, before React re-renders", () => {
    const g = overlayGuard();
    expect(g.active()).toBe(false);
    g.started();
    expect(g.active()).toBe(true); // an Export fired now must see the running bounce
    g.sync(true);
    expect(g.active()).toBe(true);
  });
  it("is free again after a failed start or when the overlay closes", () => {
    const g = overlayGuard();
    g.started();
    g.failed();
    expect(g.active()).toBe(false);
    g.started();
    g.sync(false); // the bounce ended (overlay closed by its final event)
    expect(g.active()).toBe(false);
  });
});

describe("exportAudio: no bounce ends silently", () => {
  it("a busy check that never answers ends with a visible error, not silence", async () => {
    vi.useFakeTimers();
    try {
      const { d, calls } = deps({ busyReason: vi.fn(() => new Promise<null>(() => {})) });
      const run = exportAudio(d);
      await vi.advanceTimersByTimeAsync(60_000);
      await run;
      expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/did not answer/), true);
      expect(calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a second start while the first is still preparing says so", async () => {
    let release!: (v: null) => void;
    const first = deps({ busyReason: vi.fn(() => new Promise<null>((r) => { release = r; })) });
    const running = exportAudio(first.d);
    const second = deps();
    await exportAudio(second.d);
    expect(second.d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/already being prepared/));
    release(null);
    await running;
  });

  it("cancelling the notice dialog says that nothing was written", async () => {
    const { d } = deps({ codeNotices: vi.fn(async () => ["c1, pass 2: boom"]), confirmNotices: vi.fn(async () => false) });
    await exportAudio(d);
    expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/cancelled.*no file was written/i));
  });
});

describe("exportAudio: a failure after the busy check still ends visibly", () => {
  it("the save dialog failing says why, and nothing is started", async () => {
    const { d, calls } = deps({ pickPath: vi.fn(async () => { throw new Error("dialog plugin unavailable"); }) });
    await exportAudio(d);
    expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/Bounce failed: dialog plugin unavailable/), true);
    expect(calls).toEqual([]);
  });
});
