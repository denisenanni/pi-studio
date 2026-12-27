import { describe, expect, it } from "vitest";
import { sampleLabel } from "./types";

describe("sampleLabel", () => {
  it("a bundled sample is shown by its name", () => {
    expect(sampleLabel(undefined, "bd_haus")).toBe("bd_haus");
  });

  it("an imported sample is shown by its imported name, not its id", () => {
    const project = { sampleMeta: { "user:abc": { name: "Kick one", fileName: "Kick one.wav" } } };
    expect(sampleLabel(project, "user:abc")).toBe("Kick one");
  });

  it("an imported sample with no name in the song says so, and never shows its id", () => {
    expect(sampleLabel({ sampleMeta: {} }, "user:abc")).toBe("imported sample");
    expect(sampleLabel(undefined, "user:abc")).toBe("imported sample");
  });
});
