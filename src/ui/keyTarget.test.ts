// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isHandleTarget, isTypingTarget } from "./keyTarget";

describe("isTypingTarget", () => {
  it("a text area, input or select is a typing target", () => {
    expect(isTypingTarget(document.createElement("textarea"))).toBe(true);
    expect(isTypingTarget(document.createElement("input"))).toBe(true);
    expect(isTypingTarget(document.createElement("select"))).toBe(true);
  });
  it("a content-editable element is a typing target", () => {
    const d = document.createElement("div");
    d.setAttribute("contenteditable", "true");
    expect(isTypingTarget(d)).toBe(true);
  });
  it("a button or the page itself is not", () => {
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
    expect(isTypingTarget(document.body)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("isHandleTarget", () => {
  it("is true for a grip on the waveform, false for other controls", () => {
    const plot = document.createElement("div");
    plot.className = "sx-wave-grips";
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-start";
    plot.appendChild(grip);
    expect(isHandleTarget(grip)).toBe(true);
    expect(isHandleTarget(document.createElement("button"))).toBe(false);
    expect(isHandleTarget(null)).toBe(false);
  });

  it("text fields are typing targets, not handles", () => {
    expect(isTypingTarget(document.createElement("input"))).toBe(true);
    expect(isHandleTarget(document.createElement("input"))).toBe(false);
  });
});
