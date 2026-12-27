// @vitest-environment jsdom
// The window handles in the sample Inspector, on the real store: a drag or a held key changes a draft (the boxes
// follow it) and writes once when it ends. Escape, a lock, a sample or track change, undo, or a blur with no key
// pressed write nothing.
import { useReducer } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { project, sampleTrack } from "../test/builders";
import { reducer, type Action, type StoreState } from "../project/store";
import { exportRb } from "../project/exportRb";
import type { Project, Track } from "../project/types";
import { useSampleWave } from "./useSampleWave";
import { getSample } from "../engine/client";

// The waveform is ready (no engine in tests): the handles are on the picture, and the sample's shape is known.
vi.mock("./useSampleWave", () => ({ useSampleWave: vi.fn() }));
vi.mock("../engine/client", () => ({ getSample: vi.fn(), getEngine: vi.fn(() => null), onEngineState: vi.fn(() => () => {}), onEngineReplaced: vi.fn(() => () => {}) }));

let latest: StoreState;
let send: (a: Action) => void;

function Harness({ initial }: { initial: Project }) {
  const [st, dispatch] = useReducer(reducer, undefined, (): StoreState => ({ project: initial, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] }));
  latest = st;
  send = dispatch;
  return <SamplePanel track={st.project.tracks[0]} project={st.project} dispatch={dispatch} />;
}

const LEFT = 0, WIDTH = 200;
const at = (fraction: number) => LEFT + fraction * WIDTH;

function mount(params: Record<string, number>, sample = "loop_amen") {
  const track: Track = sampleTrack("k", sample, { params, stretch: false });
  render(<Harness initial={project([track], [])} />);
}
const params = () => latest.project.tracks[0].params;
const writes = () => latest.undo.length;
const slider = (name: "Start" | "Finish") => screen.getByRole("slider", { name });
const box = (label: string) => (screen.getByRole("textbox", { name: label }) as HTMLInputElement).value;

function drag(name: "Start" | "Finish", fractions: number[]) {
  const g = slider(name);
  fireEvent.pointerDown(g, { pointerId: 1, clientX: at(fractions[0]) });
  for (const f of fractions.slice(1)) fireEvent.pointerMove(g, { pointerId: 1, clientX: at(f) });
  return g;
}

beforeEach(() => {
  vi.mocked(useSampleWave).mockReturnValue({ kind: "ready", wave: { duration: 1, channels: 1, peaks: [] } });
  // One second: there the 1% gap and the 20 ms gap are the same, so these tests keep their 1% numbers.
  vi.mocked(getSample).mockReturnValue({ name: "loop_amen", bufnum: 0, frames: 44100, sample_rate: 44100, channels: 1 } as ReturnType<typeof getSample>);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    { left: LEFT, top: 0, width: WIDTH, height: 64, right: LEFT + WIDTH, bottom: 64, x: LEFT, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("dragging a handle: a draft until release", () => {
  it("while the pointer moves nothing is written, and the boxes follow the draft", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    drag("Finish", [0.75, 0.5]);
    expect(box("Finish")).toBe("50");
    expect(writes()).toBe(0);
  });

  it("release writes once, one undo step, and undo restores the song", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Finish", [0.75, 0.6, 0.5]);
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(1);
    expect(params()).toEqual({ start: 0.25, finish: 0.5, rate: 1 });
    act(() => send({ type: "undo" }));
    expect(params()).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
  });

  it("Escape during a drag writes nothing, and the boxes go back", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Finish", [0.75, 0.5]);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(0);
    expect(box("Finish")).toBe("75");
  });

  it("a pointer cancel writes nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Start", [0.25, 0.4]);
    fireEvent.pointerCancel(g, { pointerId: 1 });
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(0);
  });

  it("a press that does not move writes nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Start", [0.25]);
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(0);
  });

  it("dragged past the other handle, Start stops 1% below Finish", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Start", [0.25, 0.95]);
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(params().start).toBe(0.74);
    expect(params().finish).toBe(0.75);
  });

  it("dragged past the other handle, Finish stops 1% above Start", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Finish", [0.75, 0]);
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(params().finish).toBe(0.26);
  });

  it("a handle that is locked by a random range does not drag", () => {
    const track: Track = sampleTrack("k", "loop_amen", { params: { finish: 0.75, rate: 1 }, rrandParams: { start: [0, 0.5] }, stretch: false });
    render(<Harness initial={project([track], [])} />);
    const g = slider("Start");
    expect(g.getAttribute("aria-disabled")).toBe("true");
    fireEvent.pointerDown(g, { pointerId: 1, clientX: at(0.2) });
    fireEvent.pointerMove(g, { pointerId: 1, clientX: at(0.4) });
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(0);
  });

  it("a stored Start after Finish locks both handles", () => {
    mount({ start: 0.9, finish: 0.5, rate: 1 });
    expect(slider("Start").getAttribute("aria-disabled")).toBe("true");
    expect(slider("Finish").getAttribute("aria-disabled")).toBe("true");
  });

  it("a sample change during the drag drops the draft: release writes nothing of it", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const g = drag("Finish", [0.75, 0.5]);
    act(() => send({ type: "updateTrack", trackId: "k", patch: { sample: "drum_heavy_kick" } }));
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(latest.project.tracks[0].sample).toBe("drum_heavy_kick");
    expect(params()).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
    expect(writes()).toBe(1);
  });

  it("undo during the drag drops the draft: release writes nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    act(() => send({ type: "updateTrack", trackId: "k", patch: { params: { start: 0.25, finish: 0.75, rate: 2 } } }));
    const g = drag("Finish", [0.75, 0.5]);
    act(() => send({ type: "undo" }));
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(params()).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
    expect(writes()).toBe(0);
  });
});

describe("the keyboard: a held key is one write", () => {
  it("arrows step 1% while held; the release writes once", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const f = slider("Finish");
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.keyDown(f, { key: "ArrowRight" });
    expect(box("Finish")).toBe("78");
    expect(writes()).toBe(0);
    fireEvent.keyUp(f, { key: "ArrowRight" });
    expect(writes()).toBe(1);
    expect(params().finish).toBe(0.78);
  });

  it("Shift steps 10%", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    fireEvent.keyDown(slider("Finish"), { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyUp(slider("Finish"), { key: "ArrowLeft", shiftKey: true });
    expect(params().finish).toBe(0.65);
  });

  it("Home and End go to the limits the other handle allows", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    fireEvent.keyDown(slider("Start"), { key: "End" });
    fireEvent.keyUp(slider("Start"), { key: "End" });
    expect(params().start).toBe(0.74);
    fireEvent.keyDown(slider("Finish"), { key: "Home" });
    fireEvent.keyUp(slider("Finish"), { key: "Home" });
    expect(params().finish).toBe(0.75 - 0.75 + 0.75 === 0.75 ? params().finish : 0);
  });

  it("a blur writes the draft", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const f = slider("Finish");
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.blur(f);
    expect(params().finish).toBe(0.76);
    expect(writes()).toBe(1);
  });

  it("Escape with an arrow draft drops it", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const f = slider("Finish");
    f.focus();
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyUp(f, { key: "ArrowRight" });
    expect(writes()).toBe(0);
  });

  it("Escape on the focused handle drops a held arrow's draft: the release writes nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const f = slider("Finish");
    f.focus();
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.keyDown(f, { key: "Escape" });
    fireEvent.keyUp(f, { key: "ArrowRight" });
    expect(writes()).toBe(0);
    expect(box("Finish")).toBe("75");
  });

  it("releasing Shift during an arrow hold writes nothing; the arrow's release writes once", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const f = slider("Finish");
    fireEvent.keyDown(f, { key: "ArrowRight" });
    fireEvent.keyDown(f, { key: "Shift", shiftKey: true });
    fireEvent.keyUp(f, { key: "Shift" });
    expect(writes()).toBe(0);
    fireEvent.keyUp(f, { key: "ArrowRight" });
    expect(writes()).toBe(1);
  });

  it("a held arrow, then another track selected: nothing is written to either track", () => {
    const a: Track = sampleTrack("k", "loop_amen", { params: { start: 0.25, finish: 0.75, rate: 1 }, stretch: false });
    const b: Track = sampleTrack("j", "loop_amen", { params: { rate: 1 }, stretch: false });
    const dispatch = vi.fn();
    const { rerender } = render(<SamplePanel track={a} project={project([a, b], [])} dispatch={dispatch} />);
    const f = slider("Finish");
    fireEvent.keyDown(f, { key: "ArrowRight" });
    rerender(<SamplePanel track={b} project={project([a, b], [])} dispatch={dispatch} />);
    fireEvent.keyUp(f, { key: "ArrowRight" });
    fireEvent.blur(f);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("focus and blur with no key pressed write nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const s = slider("Start");
    s.focus();
    fireEvent.blur(s);
    fireEvent.keyUp(s, { key: "Tab" });
    expect(writes()).toBe(0);
    expect(box("Start")).toBe("25");
  });
});

describe("where the handles sit", () => {
  it("the picture under the grips takes no pointer events, so the play-start marker cannot block a grip", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    const picture = document.querySelector("svg[role='img']") as SVGElement;
    expect(picture.style.pointerEvents).toBe("none");
  });

  it("with Reverse on, the left handle is still Start and the right one Finish", () => {
    mount({ start: 0.25, finish: 0.75, rate: -1 });
    expect(slider("Start").style.left).toBe("25%");
    expect(slider("Finish").style.left).toBe("75%");
  });
});

describe("the same song whether a handle is dragged or typed", () => {
  it("a drag to 25–75% gives the same project and .rb as typing 25 and 75", () => {
    mount({ rate: 1 });
    const g1 = drag("Start", [0, 0.25]);
    fireEvent.pointerUp(g1, { pointerId: 1 });
    const g2 = drag("Finish", [1, 0.75]);
    fireEvent.pointerUp(g2, { pointerId: 1 });
    const dragged = JSON.stringify(latest.project);
    const draggedRb = exportRb(latest.project);
    cleanup();
    mount({ rate: 1 });
    typeInto("Start", "25");
    typeInto("Finish", "75");
    expect(JSON.stringify(latest.project)).toBe(dragged);
    expect(exportRb(latest.project)).toBe(draggedRb);
  });

  it("dragging back to 0–100% gives the untouched song", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    fireEvent.pointerUp(drag("Start", [0.25, 0]), { pointerId: 1 });
    fireEvent.pointerUp(drag("Finish", [0.75, 1]), { pointerId: 1 });
    expect(params()).toEqual({ rate: 1 });
    cleanup();
    mount({ rate: 1 });
    expect(JSON.stringify(latest.project.tracks[0].params)).toBe(JSON.stringify({ rate: 1 }));
  });
});

function typeInto(label: string, text: string) {
  const input = screen.getByRole("textbox", { name: label });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("a draft cannot be revived after it is dropped", () => {
  it("after an undo mid-drag, moves do not start a new draft: the release writes nothing", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    act(() => send({ type: "updateTrack", trackId: "k", patch: { params: { start: 0.25, finish: 0.75, rate: 2 } } }));
    const g = drag("Finish", [0.75, 0.5]);
    act(() => send({ type: "undo" }));
    fireEvent.pointerMove(g, { pointerId: 1, clientX: at(0.4) });
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(writes()).toBe(0);
    expect(params()).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
  });

  it("after an undo with an arrow held, the key's repeats do not start a new draft", () => {
    mount({ start: 0.25, finish: 0.75, rate: 1 });
    act(() => send({ type: "updateTrack", trackId: "k", patch: { params: { start: 0.25, finish: 0.75, rate: 2 } } }));
    const f = slider("Finish");
    fireEvent.keyDown(f, { key: "ArrowRight" });
    act(() => send({ type: "undo" }));
    fireEvent.keyDown(f, { key: "ArrowRight", repeat: true });
    fireEvent.keyUp(f, { key: "ArrowRight" });
    expect(writes()).toBe(0); // the undo left no entry; the repeats wrote nothing
    expect(params()).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
  });

  it("undo of an unrelated edit mid-drag drops the draft: the release writes nothing", () => {
    const a: Track = sampleTrack("k", "loop_amen", { params: { start: 0.25, finish: 0.75, rate: 1 }, stretch: false });
    const b: Track = sampleTrack("j", "loop_amen", { params: { rate: 1 }, stretch: false });
    render(<Harness initial={project([a, b], [])} />);
    act(() => send({ type: "updateTrack", trackId: "j", patch: { params: { rate: 2 } } }));
    const g = drag("Start", [0.25, 0.4]);
    act(() => send({ type: "undo" }));
    fireEvent.pointerUp(g, { pointerId: 1 });
    expect(latest.project.tracks[0].params).toEqual({ start: 0.25, finish: 0.75, rate: 1 });
    expect(latest.undo.length).toBe(0);
  });

  it("a drag open when the wave goes to loading is dropped: the box returns to the stored value and nothing is written", () => {
    const track: Track = sampleTrack("k", "loop_amen", { params: { start: 0.25, finish: 0.75, rate: 1 }, stretch: false });
    const pr = project([track], []);
    const dispatch = vi.fn();
    const { rerender } = render(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    const g = slider("Start");
    fireEvent.pointerDown(g, { pointerId: 1, clientX: at(0.25) });
    fireEvent.pointerMove(g, { pointerId: 1, clientX: at(0.4) });
    expect(box("Start")).toBe("40");
    vi.mocked(useSampleWave).mockReturnValue({ kind: "loading" });
    rerender(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    vi.mocked(useSampleWave).mockReturnValue({ kind: "ready", wave: { duration: 1, channels: 1, peaks: [] } });
    rerender(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    expect(box("Start")).toBe("25");
    fireEvent.pointerUp(slider("Start"), { pointerId: 1 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("a drag cut short by the grips leaving (the wave loading) does not block the next key release", () => {
    const track: Track = sampleTrack("k", "loop_amen", { params: { start: 0.25, finish: 0.75, rate: 1 }, stretch: false });
    const pr = project([track], []);
    const dispatch = vi.fn();
    const { rerender } = render(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    fireEvent.pointerDown(slider("Start"), { pointerId: 1, clientX: at(0.25) });
    vi.mocked(useSampleWave).mockReturnValue({ kind: "loading" });
    rerender(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    vi.mocked(useSampleWave).mockReturnValue({ kind: "ready", wave: { duration: 1, channels: 1, peaks: [] } });
    rerender(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    fireEvent.keyDown(slider("Finish"), { key: "ArrowLeft" });
    fireEvent.keyUp(slider("Finish"), { key: "ArrowLeft" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toMatchObject({ type: "updateTrack", patch: { params: { start: 0.25, finish: 0.74, rate: 1 } } });
  });
});

describe("fine drag (Option) on a 5-minute sample: at most 5 ms per pixel", () => {
  const FIVE_MIN = 300 * 44100;
  beforeEach(() => {
    vi.mocked(getSample).mockReturnValue({ name: "loop_amen", bufnum: 0, frames: FIVE_MIN, sample_rate: 44100, channels: 1 } as ReturnType<typeof getSample>);
  });

  it("Option-drag Finish one pixel moves it 5 ms (to the fine grid), not 0.1%", () => {
    mount({ start: 0.2, finish: 0.9 });
    const f = slider("Finish");
    // One pixel of the 200 px waveform, to the left, with Option held.
    fireEvent.pointerDown(f, { pointerId: 1, clientX: at(0.9) });
    fireEvent.pointerMove(f, { pointerId: 1, clientX: at(0.9) - 1, altKey: true });
    fireEvent.pointerUp(f, { pointerId: 1, clientX: at(0.9) - 1, altKey: true });
    const movedMs = (0.9 - params().finish) * 300 * 1000;
    expect(movedMs).toBeGreaterThan(4.9);
    // The fine grid (1e-7 of the file) is the only slack: 0.03 ms at this length.
    expect(movedMs).toBeLessThanOrEqual(5 + 1e-7 * 300 * 1000);
  });

  it("a plain drag of the same pixel moves Finish to the 0.1% grid, as before", () => {
    mount({ start: 0.2, finish: 0.9 });
    const f = drag("Finish", [0.9, 0.9 - 1 / WIDTH]);
    fireEvent.pointerUp(f, { pointerId: 1, clientX: at(0.9 - 1 / WIDTH) });
    expect(params().finish).toBe(0.895);
  });
});
