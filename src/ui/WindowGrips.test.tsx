// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WindowGrips } from "./WindowGrips";

const handlers = () => ({
  onDown: vi.fn(), onMove: vi.fn(), onUp: vi.fn(), onCancel: vi.fn(), onKey: vi.fn(), onKeyUp: vi.fn(), onBlur: vi.fn(),
});

function setup(over: Partial<{ start: number; finish: number; locked: { start: boolean; finish: boolean } }> = {}) {
  const h = handlers();
  render(<WindowGrips start={over.start ?? 0.25} finish={over.finish ?? 0.75} locked={over.locked ?? { start: false, finish: false }} {...h} />);
  return h;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("WindowGrips: where the grips are", () => {
  it("one slider per handle, with its value as a percentage", () => {
    setup();
    const s = screen.getByRole("slider", { name: "Start" });
    const f = screen.getByRole("slider", { name: "Finish" });
    expect(s.getAttribute("aria-valuenow")).toBe("25");
    expect(f.getAttribute("aria-valuenow")).toBe("75");
    expect(s.style.left).toBe("25%");
    expect(f.style.left).toBe("75%");
  });

  it("Start is the top half and Finish the bottom half, so both stay grabbable at a 1% gap", () => {
    setup({ start: 0.25, finish: 0.26 });
    const s = screen.getByRole("slider", { name: "Start" });
    expect(s.className).toContain("sx-wave-grip-start");
    expect(s.style.top).toBe("0%");
    expect(s.style.height).toBe("50%");
    expect(screen.getByRole("slider", { name: "Finish" }).style.top).toBe("50%");
    expect(screen.getByRole("slider", { name: "Finish" }).className).toContain("sx-wave-grip-finish");
  });

  it("a locked handle is marked disabled, leaves the tab order and does not start a drag", () => {
    const h = setup({ locked: { start: true, finish: false } });
    const s = screen.getByRole("slider", { name: "Start" });
    expect(s.getAttribute("aria-disabled")).toBe("true");
    expect(s.getAttribute("tabindex")).toBe("-1");
    fireEvent.pointerDown(s, { pointerId: 1, clientX: 10 });
    fireEvent.keyDown(s, { key: "ArrowRight" });
    expect(h.onDown).not.toHaveBeenCalled();
    expect(h.onKey).not.toHaveBeenCalled();
  });
});

describe("WindowGrips: pointer", () => {
  it("with Option held the move reports fine, and the movement since the last report", () => {
    const rect = { left: 0, top: 0, width: 200, height: 64, right: 200, bottom: 64, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
    const h = setup();
    const f = screen.getByRole("slider", { name: "Finish" });
    fireEvent.pointerDown(f, { pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(f, { pointerId: 1, clientX: 99, altKey: true });
    expect(h.onMove).toHaveBeenLastCalledWith("finish", 0.495, 200, true, expect.closeTo(-0.005, 12));
    fireEvent.pointerMove(f, { pointerId: 1, clientX: 98, altKey: true });
    expect(h.onMove).toHaveBeenLastCalledWith("finish", 0.49, 200, true, expect.closeTo(-0.005, 12));
  });

  it("a pointer down starts a drag; moves report where the pointer is across the waveform; up and cancel end it", () => {
    const rect = { left: 0, top: 0, width: 200, height: 64, right: 200, bottom: 64, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
    const h = setup();
    const f = screen.getByRole("slider", { name: "Finish" });
    fireEvent.pointerDown(f, { pointerId: 1, clientX: 150 });
    expect(h.onDown).toHaveBeenCalledWith("finish");
    fireEvent.pointerMove(f, { pointerId: 1, clientX: 50 });
    expect(h.onMove).toHaveBeenLastCalledWith("finish", 0.25, 200, false, -0.5);
    fireEvent.pointerUp(f, { pointerId: 1, clientX: 50 });
    expect(h.onUp).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(f, { pointerId: 2, clientX: 100 });
    fireEvent.pointerCancel(f, { pointerId: 2 });
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape during a drag cancels it once; Escape with no drag does nothing", () => {
    const h = setup();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(h.onCancel).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("slider", { name: "Start" }), { pointerId: 1, clientX: 10 });
    fireEvent.keyDown(window, { key: "Escape" });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("WindowGrips: keyboard", () => {
  it("arrows step, Shift steps by 10%, Home and End go to the limits", () => {
    const h = setup();
    const s = screen.getByRole("slider", { name: "Start" });
    fireEvent.keyDown(s, { key: "ArrowRight" });
    expect(h.onKey).toHaveBeenLastCalledWith("start", "forward", false, false);
    fireEvent.keyDown(s, { key: "ArrowLeft", shiftKey: true });
    expect(h.onKey).toHaveBeenLastCalledWith("start", "back", true, false);
    fireEvent.keyDown(s, { key: "Home" });
    expect(h.onKey).toHaveBeenLastCalledWith("start", "min", false, false);
    fireEvent.keyDown(s, { key: "End" });
    expect(h.onKey).toHaveBeenLastCalledWith("start", "max", false, false);
  });

  it("the key's release and the handle's blur are reported, so a held key is written once", () => {
    const h = setup();
    const f = screen.getByRole("slider", { name: "Finish" });
    fireEvent.keyUp(f, { key: "ArrowUp" });
    fireEvent.blur(f);
    expect(h.onKeyUp).toHaveBeenCalledTimes(1);
    expect(h.onBlur).toHaveBeenCalledWith("finish");
  });

  it("Escape on a focused grip reaches the window and cancels the draft", () => {
    const h = setup();
    const f = screen.getByRole("slider", { name: "Finish" });
    f.focus();
    fireEvent.keyDown(f, { key: "Escape" });
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  it("releasing a key that is not a step (Shift) is not a release of the handle", () => {
    const h = setup();
    fireEvent.keyUp(screen.getByRole("slider", { name: "Finish" }), { key: "Shift" });
    expect(h.onKeyUp).not.toHaveBeenCalled();
  });

  it("arrow and Home/End keys do not reach the window's shortcut listeners", () => {
    setup();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    fireEvent.keyDown(screen.getByRole("slider", { name: "Start" }), { key: "ArrowRight" });
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("WindowGrips: a drag focuses its handle, and an abandoned drag does not outlive its grips", () => {
  it("a pointer down focuses the grip, so the arrows that follow reach it", () => {
    setup();
    const f = screen.getByRole("slider", { name: "Finish" });
    fireEvent.pointerDown(f, { pointerId: 1, clientX: 10 });
    expect(document.activeElement).toBe(f);
  });

  it("a key release is not reported while a drag is in progress on this handle", () => {
    const h = setup();
    fireEvent.pointerDown(screen.getByRole("slider", { name: "Start" }), { pointerId: 1, clientX: 10 });
    fireEvent.keyUp(screen.getByRole("slider", { name: "Start" }), { key: "ArrowRight" });
    expect(h.onKeyUp).not.toHaveBeenCalled();
  });
});

describe("WindowGrips: a drag that cannot capture the pointer ends when the pointer leaves", () => {
  it("leaving the grip mid-drag ends it once, and a later key release is reported again", () => {
    const h = setup();
    const s = screen.getByRole("slider", { name: "Start" });
    fireEvent.pointerDown(s, { pointerId: 9, clientX: 10 });
    fireEvent.pointerLeave(s, { pointerId: 9 });
    expect(h.onUp).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(s, { key: "ArrowRight" });
    expect(h.onKeyUp).toHaveBeenCalledTimes(1);
  });
});

describe("WindowGrips: only the primary button drags", () => {
  it("a right-click or middle-click on a grip does not start a drag", () => {
    const h = setup();
    const s = screen.getByRole("slider", { name: "Start" });
    fireEvent.pointerDown(s, { pointerId: 3, button: 2, clientX: 10 });
    fireEvent.pointerUp(s, { pointerId: 3, button: 2, clientX: 10 });
    expect(h.onDown).not.toHaveBeenCalled();
    expect(h.onUp).not.toHaveBeenCalled();
  });
});
