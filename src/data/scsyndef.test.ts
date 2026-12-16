import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScsyndef } from "./scsyndef";

/** A synthdef file as scsynth's format describes it (big-endian), with the given header parts. */
function scsyndef(version: 1 | 2, name: string, constants: number[], params: number[], names: [string, number][]): Uint8Array {
  const out: number[] = [];
  const int = (v: number, bytes: number) => { for (let i = bytes - 1; i >= 0; i--) out.push((v >> (8 * i)) & 0xff); };
  const count = (v: number) => int(v, version === 1 ? 2 : 4);
  const float = (v: number) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v); for (let i = 0; i < 4; i++) out.push(b.getUint8(i)); };
  const pstring = (s: string) => { out.push(s.length); for (const c of s) out.push(c.charCodeAt(0)); };
  for (const c of "SCgf") out.push(c.charCodeAt(0));
  int(version, 4);
  int(1, 2); // one def
  pstring(name);
  count(constants.length); constants.forEach(float);
  count(params.length); params.forEach(float);
  count(names.length); for (const [n, i] of names) { pstring(n); count(i); }
  count(0); // no UGens (not read)
  return new Uint8Array(out);
}

describe("parseScsyndef", () => {
  it("reads the name and the parameters with their defaults, in parameter order", () => {
    const f = scsyndef(1, "sonic-pi-test", [0, 1.5], [52, 1, 0.25], [["amp", 1], ["note", 0], ["release", 2]]);
    expect(parseScsyndef(f)).toEqual({
      name: "sonic-pi-test",
      params: [{ key: "note", default: 52 }, { key: "amp", default: 1 }, { key: "release", default: 0.25 }],
    });
  });
  it("reads version 2 files (32-bit counts)", () => {
    const f = scsyndef(2, "sonic-pi-v2", [], [100, 0.5], [["cutoff", 0], ["res", 1]]);
    expect(parseScsyndef(f).params).toEqual([{ key: "cutoff", default: 100 }, { key: "res", default: 0.5 }]);
  });
  it("refuses a file that isn't a synthdef or is cut short", () => {
    expect(() => parseScsyndef(new TextEncoder().encode("hello, not a synthdef"))).toThrow(/not a synthdef/);
    const f = scsyndef(1, "sonic-pi-test", [0], [1, 2], [["a", 0], ["b", 1]]);
    expect(() => parseScsyndef(f.slice(0, f.length - 8))).toThrow(/cut short/);
  });
  it("reads a real bundled synthdef (prophet)", () => {
    const file = join(__dirname, "../../src-tauri/resources/engine/synthdefs/sonic-pi-prophet.scsyndef");
    const info = parseScsyndef(new Uint8Array(readFileSync(file)));
    expect(info.name).toBe("sonic-pi-prophet");
    const keys = info.params.map((p) => p.key);
    for (const k of ["note", "amp", "attack", "release", "cutoff", "res", "pan"]) expect(keys).toContain(k);
    expect(info.params.find((p) => p.key === "amp")?.default).toBe(1);
  });
});
