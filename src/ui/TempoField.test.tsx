// @vitest-environment jsdom
// The tempo in the control bar: type a value and press Return (or leave the field), or step it with the arrows.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TempoField } from "./ControlBar";

afterEach(cleanup);

function mount(bpm = 120) {
  const onChange = vi.fn();
  const r = render(<TempoField bpm={bpm} onChange={onChange} />);
  return { input: screen.getByLabelText("Tempo") as HTMLInputElement, onChange, rerender: (b: number) => r.rerender(<TempoField bpm={b} onChange={onChange} />) };
}

describe("the tempo field", () => {
  it("a typed value is applied on Return", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(90);
  });

  it("a value that is not complete yet is not applied while typing", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: "9" } });   // on the way to 90 or 95
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("9");
  });

  it("leaving the field applies a valid typed value", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: "140" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(140);
  });

  it("a value out of range is not applied, and the field shows the tempo again", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("120");
  });

  it("Escape drops the typed value", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("120");
  });

  it("the down and up arrows step the tempo by 1 BPM, and Shift by 10", () => {
    const { input, onChange } = mount(120);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(121);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(119);
    fireEvent.keyDown(input, { key: "ArrowUp", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(130);
    fireEvent.keyDown(input, { key: "ArrowDown", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(110);
  });

  it("the arrows stop at 20 and 300", () => {
    const top = mount(300);
    fireEvent.keyDown(top.input, { key: "ArrowUp" });
    expect(top.onChange).not.toHaveBeenCalled();
    cleanup();
    const bottom = mount(20);
    fireEvent.keyDown(bottom.input, { key: "ArrowDown", shiftKey: true });
    expect(bottom.onChange).not.toHaveBeenCalled();
  });

  it("an arrow step drops a half-typed value", () => {
    const { input, onChange, rerender } = mount(120);
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(121);
    rerender(121);   // the song's tempo is now 121
    expect(input.value).toBe("121");
  });

  it("Enter applies the tempo once (leaving the field afterwards does not apply it again)", () => {
    const { input, onChange } = mount();
    input.focus();
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("Escape drops the typed value even when the field then loses focus", () => {
    const { input, onChange } = mount();
    input.focus();
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("120");
  });

  it("only whole numbers are a tempo: 90.5 and 1e2 are not applied", () => {
    const { input, onChange } = mount();
    for (const v of ["90.5", "1e2", "0x50"]) {
      fireEvent.change(input, { target: { value: v } });
      fireEvent.keyDown(input, { key: "Enter" });
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("spaces around a typed tempo are allowed; the tempo is the number", () => {
    const { input, onChange } = mount();
    fireEvent.change(input, { target: { value: " 90 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(90);
  });

  it("a tempo that changes from outside drops a half-typed value (it is not applied over the new song)", () => {
    const { input, onChange, rerender } = mount(120);
    fireEvent.change(input, { target: { value: "90" } });
    rerender(140);   // the song changed under the field
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("140");
  });
});
