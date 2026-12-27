// @vitest-environment jsdom
// Musical typing: a letter plays a note, except from a focused window handle (a grip takes its own keys).
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyboardPanel } from "./KeyboardPanel";
import { midiPlay } from "../engine/midi";

vi.mock("../engine/midi", () => ({ midiPlay: vi.fn() }));

beforeEach(() => { vi.mocked(midiPlay).mockClear(); });
afterEach(() => { cleanup(); document.querySelectorAll(".sx-wave-grip").forEach((g) => g.remove()); });

describe("musical typing and the window handles", () => {
  it("control: a letter plays a note from the page", () => {
    render(<KeyboardPanel targetName="t" armed={false} />);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(midiPlay).toHaveBeenCalled();
  });

  it("a letter pressed on a focused window handle plays nothing", () => {
    render(<KeyboardPanel targetName="t" armed={false} />);
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-start";
    document.body.appendChild(grip);
    fireEvent.keyDown(grip, { key: "a" });
    fireEvent.keyDown(grip, { key: "z" });
    expect(midiPlay).not.toHaveBeenCalled();
  });
});
