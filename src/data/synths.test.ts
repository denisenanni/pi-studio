import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SYNTHS, isHiddenParam } from "./synths";
import { CATALOG } from "./synthCatalog";

const DEFS = join(__dirname, "../../src-tauri/resources/engine/synthdefs");

describe("SYNTHS (what the picker and Library offer)", () => {
  it("every synth plays an existing synthdef (sonic-pi-<name>)", () => {
    for (const s of SYNTHS) expect(existsSync(join(DEFS, `sonic-pi-${s.name}.scsyndef`)), s.name).toBe(true);
  });
  it("offers every bundled instrument, each with a label, a doc and a category", () => {
    expect(SYNTHS.map((s) => s.name).sort()).toEqual(CATALOG.map((s) => s.name).sort());
    for (const s of SYNTHS) {
      expect(s.label, s.name).not.toBe("");
      expect(s.doc, s.name).not.toBe("");
      expect(s.category, s.name).not.toBe("");
    }
  });
  it("shows every real parameter with the synthdef's default, inside its range", () => {
    for (const s of SYNTHS) {
      const fromDef = CATALOG.find((c) => c.name === s.name)!.params.filter((p) => !isHiddenParam(p.key));
      expect(s.params.map((p) => p.key), s.name).toEqual(fromDef.map((p) => p.key));
      for (const p of s.params) {
        expect(p.default, `${s.name}.${p.key}`).toBe(fromDef.find((d) => d.key === p.key)!.default);
        expect(p.min <= p.default && p.default <= p.max, `${s.name}.${p.key} ${p.min}..${p.max} default ${p.default}`).toBe(true);
      }
    }
    const prophet = SYNTHS.find((s) => s.name === "prophet")!;
    expect(prophet.params.find((p) => p.key === "cutoff")).toMatchObject({ default: 110, group: "main" });
    expect(prophet.params.find((p) => p.key === "decay")).toMatchObject({ group: "main" });
  });
  it("never shows plumbing: out_bus, note (set per note), slides and curves", () => {
    for (const k of ["out_bus", "note", "cutoff_slide", "amp_slide_shape", "pan_slide_curve", "env_curve"]) expect(isHiddenParam(k), k).toBe(true);
    for (const k of ["amp", "cutoff", "decay_level", "mod_phase"]) expect(isHiddenParam(k), k).toBe(false);
    for (const s of SYNTHS) for (const p of s.params) expect(isHiddenParam(p.key), `${s.name}.${p.key}`).toBe(false);
  });
});
