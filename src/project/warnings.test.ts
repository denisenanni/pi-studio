import { describe, expect, it, vi } from "vitest";
import { codeRegionNames, confirmContinue, confirmLeftOut } from "./warnings";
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

describe("confirmLeftOut", () => {
  const code = { source: "play 60", valid: "play 60", seed: 1 };
  const withCode = project([synthTrack("t1")], [region("a", "t1", 0, 1, notePattern(1, []), { name: "Lead", code })]);
  const plain = project([synthTrack("t1")], [region("b", "t1", 0, 1, notePattern(1, []))]);

  it("asks nothing when the export would leave no code region out", async () => {
    const ask = vi.fn(async () => "Continue");
    expect(await confirmLeftOut(ask, plain, "Export", () => "The export does not include code regions")).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("names the code regions it leaves out, and continues only on Continue", async () => {
    const ask = vi.fn(async () => "Continue");
    expect(await confirmLeftOut(ask, withCode, "Export", () => "The export does not include these code regions")).toBe(true);
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("The export does not include these code regions: Lead."), expect.anything());
    expect(await confirmLeftOut(vi.fn(async () => "Cancel"), withCode, "Export", () => "x")).toBe(false);
  });

  it("one code region is named in the singular", async () => {
    const ask = vi.fn(async () => "Continue");
    await confirmLeftOut(ask, withCode, "Export", (n) => (n === 1 ? "The export does not include this code region" : "The export does not include these code regions"));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("The export does not include this code region: Lead."), expect.anything());
  });
});
