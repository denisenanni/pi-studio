// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "./Editor";
import { Modal } from "./Modal";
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

  it("a note whose only stored param is amp 1 (the default loudness) shows no marker", () => {
    const loud = { ...note(0, 60, 4), params: { amp: 1 } };
    const view = render(<Editor project={project([track], [region("r", "t", 0, 1, notePattern(1, [loud]))])} region={region("r", "t", 0, 1, notePattern(1, [loud]))} track={track} dispatch={vi.fn()} playhead={createLive(0)} />);
    const [only] = [...view.container.querySelectorAll<HTMLElement>(".sx-roll-note")];
    expect(only.querySelectorAll(".sx-roll-note-mark")).toHaveLength(0);
  });
});

describe("piano roll: keys while a dialog is open", () => {
  const track = synthTrack("t", { params: {} });
  const r = region("r", "t", 0, 1, notePattern(1, [note(0, 60, 4)]));
  const p = project([track], [r]);

  function selectFirstNote(dispatch: () => void) {
    const view = render(<Editor project={p} region={r} track={track} dispatch={dispatch} playhead={createLive(0)} />);
    const n = view.container.querySelector<HTMLElement>(".sx-roll-note")!;
    fireEvent.pointerDown(n, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(window, { button: 0, clientX: 0, clientY: 0 });
    return view;
  }

  it("control: Delete removes the selected note when no dialog is open", () => {
    const dispatch = vi.fn();
    selectFirstNote(dispatch);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(dispatch).toHaveBeenCalled();
  });

  it("with a dialog open, Delete leaves the notes alone", () => {
    const dispatch = vi.fn();
    const view = selectFirstNote(dispatch);
    view.rerender(<>
      <Editor project={p} region={r} track={track} dispatch={dispatch} playhead={createLive(0)} />
      <Modal title="t" body="b" buttons={[{ label: "OK", value: "ok", primary: true }]} onChoose={() => {}} />
    </>);
    // The pointer-up before the dialog may have saved the selection once; Delete must add nothing.
    const before = dispatch.mock.calls.length;
    fireEvent.keyDown(window, { key: "Delete" });
    expect(dispatch.mock.calls.length).toBe(before);
  });
});

