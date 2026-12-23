// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "./Editor";
import { createLive } from "./live";
import { note, notePattern, project, region, synthTrack } from "../test/builders";

afterEach(cleanup);

describe("piano roll: a note with its own params", () => {
  const track = synthTrack("t", { params: { release: 0.2 } });
  const converted = { ...note(0, 60, 4), params: { release: 0.5, amp: 0.3 } };
  const plain = note(4, 62, 2);
  const r = region("r", "t", 0, 1, notePattern(1, [converted, plain]));
  const p = project([track], [r]);

  function rollNotes(): HTMLElement[] {
    const view = render(<Editor project={p} region={r} track={track} dispatch={vi.fn()} playhead={createLive(0)} />);
    return [...view.container.querySelectorAll<HTMLElement>(".sx-roll-note")];
  }

  it("shows a marker and the tooltip's knob notice; a plain note shows neither", () => {
    const [first, second] = rollNotes();
    expect(first.querySelectorAll(".sx-roll-note-mark")).toHaveLength(1);
    expect(first.getAttribute("title")).toMatch(/^C4 · vel 102 · The track's stored release \(0\.2\) no longer changes this note/);
    expect(second.querySelectorAll(".sx-roll-note-mark")).toHaveLength(0);
    expect(second.getAttribute("title")).toBe("D4 · vel 102");
  });
});
