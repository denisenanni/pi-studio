// @vitest-environment jsdom
// The timer that stops playback at the natural end of a song must not outlive the hook: a timer
// left running fires after the window is torn down ("window is not defined" in the test run).
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tauri } from "../test/tauri";
import { makeDemoProject } from "./demo";
import { usePlayback } from "./usePlayback";

afterEach(() => { cleanup(); tauri.handlers = {}; tauri.calls.length = 0; tauri.listeners = {}; });

describe("usePlayback", () => {
  it("clears the pending end-of-song timer when it unmounts", () => {
    const set = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    try {
      const { unmount } = renderHook(() => usePlayback(makeDemoProject(), false));
      // A stop event for a moment a minute away: the hook waits for it to arrive.
      act(() => tauri.emit("engine://transport", { playing: false, run: 1, unixMs: Date.now() + 60_000, bar: 0, barMs: 1000 }));
      const wait = set.mock.calls.findIndex((args) => (args[1] as number) > 50_000);
      expect(wait).toBeGreaterThanOrEqual(0);
      const id = set.mock.results[wait].value;
      unmount();
      expect(clear.mock.calls.map((c) => c[0])).toContain(id);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });
});
