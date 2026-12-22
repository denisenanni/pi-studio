// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isTypingTarget } from "./keyTarget";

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
