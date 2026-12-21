// @vitest-environment jsdom
// The MIDI indicator's 120 ms flash timer must not outlive the component: a timer left running
// fires after the window is torn down ("window is not defined" in the test run).
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tauri } from "../test/tauri";
import { MidiIndicator } from "./MidiIndicator";

afterEach(() => { cleanup(); tauri.handlers = {}; tauri.calls.length = 0; tauri.listeners = {}; });

describe("MidiIndicator", () => {
  it("clears its pending flash timer when it unmounts", () => {
    tauri.handlers.midi_devices = () => [];
    const set = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    try {
      const { unmount } = render(<MidiIndicator engineReady />);
      act(() => tauri.emit("engine://midi", { kind: "on", note: 60, velocity: 100, unixMs: Date.now() }));
      const flash = set.mock.calls.findIndex((args) => args[1] === 120);
      expect(flash).toBeGreaterThanOrEqual(0);
      const id = set.mock.results[flash].value;
      unmount();
      expect(clear.mock.calls.map((c) => c[0])).toContain(id);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });
});
