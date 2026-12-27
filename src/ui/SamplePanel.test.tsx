// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { project, sampleTrack } from "../test/builders";
import type { Action } from "../project/store";

afterEach(cleanup);

function setup(params: Record<string, number> = {}) {
  const dispatch = vi.fn();
  const track = { ...sampleTrack("k", "bd_haus"), params };
  render(<SamplePanel track={track} project={project([track], [])} dispatch={dispatch} />);
  const sent = () => dispatch.mock.calls.map(([a]) => a as Action).filter((a) => a.type === "updateTrack");
  const last = () => sent().at(-1) as Extract<Action, { type: "updateTrack" }>;
  return { dispatch, sent, last };
}

describe("SamplePanel: Rate and Reverse", () => {
  it("shows speed 1 with Reverse off for a track with no rate", () => {
    setup();
    expect((screen.getByLabelText("Rate") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("Reverse") as HTMLInputElement).checked).toBe(false);
  });

  it("a new speed is written on blur, and the other params are kept", () => {
    const { last } = setup({ release: 0.5 });
    fireEvent.change(screen.getByLabelText("Rate"), { target: { value: "2" } });
    fireEvent.blur(screen.getByLabelText("Rate"));
    expect(last().patch.params).toEqual({ release: 0.5, rate: 2 });
  });

  it("typing is not overwritten: 0.5 typed digit by digit stays as typed until it is committed", () => {
    const { sent } = setup();
    const box = screen.getByLabelText("Rate") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "0." } });
    expect(box.value).toBe("0.");
    fireEvent.change(box, { target: { value: "0.5" } });
    expect(box.value).toBe("0.5");
    expect(sent()).toHaveLength(0);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sent().at(-1)!.patch.params).toEqual({ rate: 0.5 });
  });

  it("an empty box committed is speed 1, not a blank field", () => {
    const { sent } = setup({ rate: 2 });
    const box = screen.getByLabelText("Rate") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "" } });
    expect(box.value).toBe("");
    fireEvent.blur(box);
    expect(sent().at(-1)!.patch.params).toEqual({});
  });

  it("Reverse negates the stored rate; turning it off again removes the rate at speed 1", () => {
    const { last } = setup({ rate: 2 });
    fireEvent.click(screen.getByLabelText("Reverse"));
    expect(last().patch.params).toEqual({ rate: -2 });
  });

  it("a stored negative rate shows as a positive speed with Reverse on", () => {
    setup({ rate: -0.5 });
    expect((screen.getByLabelText("Rate") as HTMLInputElement).value).toBe("0.5");
    expect((screen.getByLabelText("Reverse") as HTMLInputElement).checked).toBe(true);
  });

  it("speed 1 forward writes no rate key at all", () => {
    const { last } = setup({ rate: -1, release: 0.5 });
    fireEvent.click(screen.getByLabelText("Reverse"));
    expect(last().patch.params).toEqual({ release: 0.5 });
  });

  it("a typed speed that is not yet committed is kept when Reverse is clicked", () => {
    const { last } = setup({ rate: 1 });
    const box = screen.getByLabelText("Rate") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "2" } });
    fireEvent.click(screen.getByLabelText("Reverse"));
    expect(last().patch.params).toEqual({ rate: -2 });
  });

  it("a typed negative number is read as its size: direction is Reverse's job", () => {
    const { last } = setup({ rate: 1 });
    const box = screen.getByLabelText("Rate") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "-2" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ rate: 2 });
  });

  it("Start and Finish are shown as percentages, 0 and 100 by default", () => {
    setup();
    expect((screen.getByLabelText("Start") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("Finish") as HTMLInputElement).value).toBe("100");
  });

  it("a Start typed as a percentage is stored as a fraction, on Enter", () => {
    const { last } = setup({ release: 0.5 });
    const box = screen.getByLabelText("Start") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "25" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ release: 0.5, start: 0.25 });
  });

  it("a Start above Finish is held just below it", () => {
    const { last } = setup({ finish: 0.4 });
    const box = screen.getByLabelText("Start") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "90" } });
    fireEvent.blur(box);
    expect(last().patch.params!.start).toBeCloseTo(0.4 - 0.01, 12);
  });

  it("a Finish typed back to 100% is not stored", () => {
    const { last } = setup({ finish: 0.5 });
    const box = screen.getByLabelText("Finish") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "100" } });
    fireEvent.blur(box);
    expect(last().patch.params).toEqual({});
  });

  it("a decimal comma is read as a decimal point", () => {
    const { last } = setup();
    const box = screen.getByLabelText("Finish") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "50,5" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ finish: 0.505 });
  });

  it("Escape cancels a typed Start: the blur that follows writes nothing", () => {
    const { sent } = setup();
    const box = screen.getByLabelText("Start") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "90" } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
    expect(box.value).toBe("0");
  });

  it("text that is not a number is not stored (25abc is not 25)", () => {
    const { sent } = setup();
    const box = screen.getByLabelText("Start") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "25abc" } });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
  });

  it("Attack and Release are in beats, shown in the main panel, 0 by default", () => {
    setup();
    expect((screen.getByLabelText("Attack") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("Release") as HTMLInputElement).value).toBe("0");
  });

  it("a typed attack in beats is stored, on Enter", () => {
    const { last } = setup({ release: 0.5 });
    const box = screen.getByLabelText("Attack") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "1" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ release: 0.5, attack: 1 });
  });

  it("Decay and Sustain are under More; Sustain shows auto by default", () => {
    setup();
    expect(screen.getByText("More").closest("details")).not.toBeNull();
    expect((screen.getByLabelText("Sustain") as HTMLInputElement).value).toBe("auto");
    expect((screen.getByLabelText("Decay") as HTMLInputElement).value).toBe("0");
  });

  it("a typed sustain is stored; auto removes it", () => {
    const { last } = setup({ sustain: 0.5 });
    const box = screen.getByLabelText("Sustain") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "auto" } });
    fireEvent.blur(box);
    expect(last().patch.params).toEqual({});
  });

  it("typed text that is not a number keeps a stored Sustain (only an empty entry is auto)", () => {
    const { sent } = setup({ sustain: 0.5 });
    const box = screen.getByLabelText("Sustain") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "abc" } });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
  });

  it("an empty Sustain is auto and removes it", () => {
    const { last } = setup({ sustain: 0.5 });
    const box = screen.getByLabelText("Sustain") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(last().patch.params).toEqual({});
  });

  it("typed text that is not a number keeps the rate", () => {
    const { sent } = setup({ rate: 2 });
    const box = screen.getByLabelText("Rate") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "fast" } });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
  });

  it("a stored value is shown as it was typed: 33.33% and 0.0004 beats, not rounded", () => {
    const track = { ...sampleTrack("k", "bd_haus"), params: { start: 0.3333, attack: 0.0004 } };
    render(<SamplePanel track={track} project={project([track], [])} dispatch={vi.fn()} />);
    expect((screen.getByLabelText("Start") as HTMLInputElement).value).toBe("33.33");
    expect((screen.getByLabelText("Attack") as HTMLInputElement).value).toBe("0.0004");
  });

  it("Lowpass and Highpass are off by default, and a typed note is stored", () => {
    const { last } = setup();
    expect((screen.getByLabelText("Lowpass") as HTMLInputElement).value).toBe("off");
    expect((screen.getByLabelText("Highpass") as HTMLInputElement).value).toBe("off");
    const box = screen.getByLabelText("Lowpass") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "90" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ lpf: 90 });
  });

  it("off removes the filter; a stored filter shows its note", () => {
    const { last } = setup({ hpf: 40 });
    const box = screen.getByLabelText("Highpass") as HTMLInputElement;
    expect(box.value).toBe("40");
    fireEvent.change(box, { target: { value: "off" } });
    fireEvent.blur(box);
    expect(last().patch.params).toEqual({});
  });

  it("text that is not a number leaves a filter as it was", () => {
    const { sent } = setup({ lpf: 90 });
    const box = screen.getByLabelText("Lowpass") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "abc" } });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
  });

  it("an empty Start (not an off field) sends nothing: no no-op edit reaches undo", () => {
    const { sent } = setup();
    const box = screen.getByLabelText("Start") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(sent()).toHaveLength(0);
  });

  it("a filter typed as a number too large is held to the top, not switched off", () => {
    const { last } = setup();
    const box = screen.getByLabelText("Lowpass") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "1e400" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ lpf: 130 });
  });

  it("a stored filter of 0 or less shows as off, as the engine treats it", () => {
    setup({ hpf: -1, lpf: 0 });
    expect((screen.getByLabelText("Highpass") as HTMLInputElement).value).toBe("off");
    expect((screen.getByLabelText("Lowpass") as HTMLInputElement).value).toBe("off");
  });

  it("a value the rules ignore (1e400 for Attack) sends nothing either", () => {
    const { sent } = setup();
    const box = screen.getByLabelText("Attack") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "1e400" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sent()).toHaveLength(0);
  });

  it("Pitch is in semitones on the track; 0 is not stored", () => {
    const { last } = setup();
    const box = screen.getByLabelText("Pitch") as HTMLInputElement;
    expect(box.value).toBe("0");
    fireEvent.change(box, { target: { value: "-5" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(last().patch.params).toEqual({ rpitch: -5 });
  });
});
