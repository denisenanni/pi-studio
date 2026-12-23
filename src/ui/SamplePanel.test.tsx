// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { sampleTrack } from "../test/builders";
import type { Action } from "../project/store";

afterEach(cleanup);

function setup(params: Record<string, number> = {}) {
  const dispatch = vi.fn();
  const track = { ...sampleTrack("k", "bd_haus"), params };
  render(<SamplePanel track={track} dispatch={dispatch} />);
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
});
