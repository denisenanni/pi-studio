import { describe, expect, it, vi } from "vitest";
import { codeRegionNames, confirmContinue } from "./warnings";
import { notePattern, project, region, synthTrack } from "../test/builders";

describe("confirmContinue", () => {
  it("is true for Continue, false for Cancel", async () => {
    const ask = vi.fn(async () => "Continue");
    expect(await confirmContinue(ask, "Bounce", "text")).toBe(true);
    expect(ask).toHaveBeenCalledWith("text", expect.objectContaining({ title: "Bounce", kind: "warning" }));
    expect(await confirmContinue(vi.fn(async () => "Cancel"), "Bounce", "text")).toBe(false);
  });

  it("is true only for the Continue label: any other answer, including a dismissal, cancels", async () => {
    expect(await confirmContinue(vi.fn(async () => "Ok"), "Export", "text")).toBe(false);
    expect(await confirmContinue(vi.fn(async () => ""), "Export", "text")).toBe(false);
  });
});

describe("codeRegionNames", () => {
  it("lists the code regions by name and nothing else", () => {
    const code = { source: "play 60", valid: "play 60", seed: 1 };
    const p = project([synthTrack("t1")], [
      region("a", "t1", 0, 1, notePattern(1, []), { name: "Lead", code }),
      region("b", "t1", 1, 1, notePattern(1, [])),
    ]);
    expect(codeRegionNames(p)).toEqual(["Lead"]);
  });
});
