// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "./Editor";
import { Modal } from "./Modal";
import { createLive } from "./live";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";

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

  it("a focused window handle takes Delete: the selected notes stay", () => {
    const dispatch = vi.fn();
    selectFirstNote(dispatch);
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-finish";
    document.body.appendChild(grip);
    const before = dispatch.mock.calls.length;
    fireEvent.keyDown(grip, { key: "Delete" });
    fireEvent.keyDown(grip, { key: "Backspace" });
    grip.remove();
    expect(dispatch.mock.calls.length).toBe(before);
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

describe("an imported sample is labelled by its name, not its id", () => {
  it("the step grid and the title show the imported name", () => {
    const track = sampleTrack("k", "user:abc");
    const r = region("r", "k", 0, 1, hitPattern(1, [0]));
    const p = { ...project([track], [r]), sampleMeta: { "user:abc": { name: "Kick one", fileName: "Kick one.wav" } } };
    const { container } = render(<Editor project={p} region={r} track={track} dispatch={vi.fn()} playhead={createLive(0)} />);
    expect(container.querySelector(".sx-steps-label")?.textContent).toBe("Kick one");
    expect(container.querySelector(".sx-editor-title")?.textContent).toMatch(/Kick one$/);
    expect(container.textContent).not.toContain("user:abc");
  });
});

describe("S7: the pitch strip under each hit", () => {
  const track = sampleTrack("k", "bd_haus");
  const pattern = hitPattern(1, [0, 4]);
  pattern.stepParams[4] = { rpitch: 3 };
  const r = region("r", "k", 0, 1, pattern);
  const p = project([track], [r]);

  function mount(dispatch = vi.fn()) {
    const view = render(<Editor project={p} region={r} track={track} dispatch={dispatch} playhead={createLive(0)} />);
    const strip = view.container.querySelector<HTMLElement>(".sx-steps-pitches")!;
    const sent = () => dispatch.mock.calls.map(([a]) => a as { type: string; pattern?: { stepParams: Record<number, Record<string, number>> } })
      .filter((a) => a.type === "updatePattern");
    return { strip, sent, dispatch };
  }

  it("dragging a hit up two semitones (12 px) sets its offset to 2 on pointer up", () => {
    const { strip, sent } = mount();
    fireEvent.pointerDown(strip, { button: 0, clientX: 5, clientY: 100 });   // step 0
    fireEvent.pointerMove(strip, { clientX: 5, clientY: 88 });
    fireEvent.pointerUp(window, { button: 0, clientX: 5, clientY: 88 });
    expect(sent().at(-1)!.pattern!.stepParams[0]).toEqual({ rpitch: 2 });
  });

  it("dragging down from a stored offset goes below it", () => {
    const { strip, sent } = mount();
    fireEvent.pointerDown(strip, { button: 0, clientX: 125, clientY: 100 });   // step 4, offset 3
    fireEvent.pointerMove(strip, { clientX: 125, clientY: 106 });              // 6 px down: one semitone
    fireEvent.pointerUp(window, { button: 0, clientX: 125, clientY: 106 });
    expect(sent().at(-1)!.pattern!.stepParams[4]).toEqual({ rpitch: 2 });
  });

  it("a right-click on a hit's pitch does not start a drag", () => {
    const { strip, sent } = mount();
    fireEvent.pointerDown(strip, { button: 2, clientX: 5, clientY: 100 });   // step 0, right button
    fireEvent.pointerMove(window, { clientX: 5, clientY: 60 });
    fireEvent.pointerUp(window, { button: 2, clientX: 5, clientY: 60 });
    expect(sent()).toHaveLength(0);
  });

  it("double-clicking a hit's pitch resets it to 0 at once", () => {
    const { strip, sent } = mount();
    const hit = strip.querySelector<HTMLElement>('[data-step="4"]')!;
    fireEvent.doubleClick(hit);
    expect(sent().at(-1)!.pattern!.stepParams[4]).toEqual({});
  });

  it("the drag keeps going when the pointer leaves the strip (it is followed on the window)", () => {
    const { strip, sent } = mount();
    fireEvent.pointerDown(strip, { button: 0, clientX: 5, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 400, clientY: 70 });   // far off the strip, 30 px up: +5
    fireEvent.pointerUp(window, { button: 0, clientX: 400, clientY: 70 });
    expect(sent().at(-1)!.pattern!.stepParams[0]).toEqual({ rpitch: 5 });
  });
});
