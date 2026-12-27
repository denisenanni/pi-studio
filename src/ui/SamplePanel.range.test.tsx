// @vitest-environment jsdom
// A random range from code, in a sample box: the box shows it read-only, × returns to one value (one undo step), and
// nothing but × changes the song.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { project, sampleTrack } from "../test/builders";
import { reducer, type StoreState } from "../project/store";
import { exportRb } from "../project/exportRb";
import { windowState } from "../project/sampleWindow";
import type { Project, RrandRange, Track } from "../project/types";

afterEach(cleanup);

// Each box that can hold a range: the key it is stored under, its label, the range, and what the box shows.
const BOXES: { key: string; label: string; range: RrandRange; shows: string }[] = [
  { key: "rate", label: "Rate", range: [0.5, 2], shows: "0.5–2" },
  { key: "start", label: "Start", range: [0.1, 0.4], shows: "10–40" },
  { key: "finish", label: "Finish", range: [0.6, 0.9], shows: "60–90" },
  { key: "attack", label: "Attack", range: [0, 1], shows: "0–1" },
  { key: "release", label: "Release", range: [0.5, 1], shows: "0.5–1" },
  { key: "decay", label: "Decay", range: [0.1, 0.2], shows: "0.1–0.2" },
  { key: "sustain", label: "Sustain", range: [0.5, 1.5], shows: "0.5–1.5" },
  { key: "rpitch", label: "Pitch", range: [-12, 12], shows: "-12–12" },
  { key: "lpf", label: "Lowpass", range: [60, 100], shows: "60–100" },
  { key: "hpf", label: "Highpass", range: [20, 40], shows: "20–40" },
];

function setup(key: string, range: RrandRange, params: Record<string, number> = { finish: 0.75, rate: 1 }) {
  const track: Track = sampleTrack("k", "loop_amen", { params, rrandParams: { [key]: range }, stretch: false });
  const pr = project([track], []);
  const dispatch = vi.fn();
  render(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
  return { track, pr, dispatch };
}

const stateOf = (pr: Project): StoreState => ({ project: pr, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] });

describe("a random range in a sample box", () => {
  it.each(BOXES)("$label shows the range read-only, with a × that names it", ({ key, label, range, shows }) => {
    setup(key, range);
    const box = screen.getByLabelText(label) as HTMLInputElement;
    expect(box.readOnly).toBe(true);
    expect(box.value).toBe(shows);
    expect(box.closest("[title]")!.getAttribute("title")).toBe("Random range from code. Press × to use one value.");
    expect(screen.getByRole("button", { name: `Remove random range from ${label}` })).toBeTruthy();
  });

  it("the range shows low to high, whichever way it was written", () => {
    setup("start", [0.4, 0.1]);
    expect((screen.getByLabelText("Start") as HTMLInputElement).value).toBe("10–40");
  });

  it.each(BOXES)("$label: displaying, focusing, typing and tabbing never change the song", ({ key, label, range }) => {
    const { dispatch, pr } = setup(key, range);
    const before = JSON.stringify(pr);
    const box = screen.getByLabelText(label);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "5" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.blur(box);
    fireEvent.focus(screen.getByRole("button", { name: `Remove random range from ${label}` }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(JSON.stringify(pr)).toBe(before);
  });

  it("the .rb export is the same until × is pressed: focus and blur do not dispatch, so the project is unchanged", () => {
    const { pr, dispatch } = setup("start", [0.1, 0.4]);
    const rb = exportRb(pr);
    const box = screen.getByLabelText("Start");
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(dispatch).not.toHaveBeenCalled();
    expect(exportRb(pr)).toBe(rb);
  });

  it("× removes only the range it is pressed on: a second range on the track survives", () => {
    const track: Track = sampleTrack("k", "loop_amen", { params: { finish: 0.75, rate: 1 }, rrandParams: { start: [0.1, 0.4], rate: [0.5, 2] }, stretch: false });
    const pr = project([track], []);
    const dispatch = vi.fn();
    render(<SamplePanel track={track} project={pr} dispatch={dispatch} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove random range from Start" }));
    const s1 = reducer(stateOf(pr), dispatch.mock.calls[0][0]);
    expect(s1.project.tracks[0].rrandParams).toEqual({ rate: [0.5, 2] });
  });

  it.each(BOXES)("$label: × removes the range, keeps the stored value, and one undo brings the range back", ({ key, label, range }) => {
    const { track, pr, dispatch } = setup(key, range, { finish: 0.75, rate: 1, [key]: key === "rate" ? 1 : 0.5 });
    fireEvent.click(screen.getByRole("button", { name: `Remove random range from ${label}` }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    const s1 = reducer(stateOf(pr), dispatch.mock.calls[0][0]);
    const after = s1.project.tracks[0];
    expect(after.rrandParams[key]).toBeUndefined();
    expect(after.params[key]).toBe(track.params[key]);
    expect(s1.undo.length).toBe(1);
    const s2 = reducer(s1, { type: "undo" });
    expect(s2.project.tracks[0].rrandParams[key]).toEqual(range);
    expect(s2.undo.length).toBe(0);
  });

  it("after × with no stored value, the box shows the default", () => {
    const { pr, dispatch, track } = setup("attack", [0, 1], {});
    fireEvent.click(screen.getByRole("button", { name: "Remove random range from Attack" }));
    const s1 = reducer(stateOf(pr), dispatch.mock.calls[0][0]);
    cleanup();
    render(<SamplePanel track={s1.project.tracks[0]} project={s1.project} dispatch={vi.fn()} />);
    expect((screen.getByLabelText("Attack") as HTMLInputElement).value).toBe("0");
    expect(track.rrandParams.attack).toEqual([0, 1]);
  });

  it("after × on Start the waveform's lock clears", () => {
    const { pr, dispatch } = setup("start", [0.1, 0.4], { finish: 0.75 });
    const facts = { frames: 77321, sample_rate: 44100, channels: 2 };
    const before = windowState(pr.tracks[0], [], pr, facts);
    expect(before.lock.start).toBe("random 10–40%");
    fireEvent.click(screen.getByRole("button", { name: "Remove random range from Start" }));
    const s1 = reducer(stateOf(pr), dispatch.mock.calls[0][0]);
    expect(windowState(s1.project.tracks[0], [], s1.project, facts).lock.start).toBeUndefined();
  });

  it("after × on Start, a stored Start after Finish keeps the lock rule", () => {
    const { pr, dispatch } = setup("start", [0.8, 0.9], { start: 0.9, finish: 0.5 });
    fireEvent.click(screen.getByRole("button", { name: "Remove random range from Start" }));
    const s1 = reducer(stateOf(pr), dispatch.mock.calls[0][0]);
    const facts = { frames: 77321, sample_rate: 44100, channels: 2 };
    expect(windowState(s1.project.tracks[0], [], s1.project, facts).lock.start).toBe("after Finish, fix it in the boxes");
  });
});
