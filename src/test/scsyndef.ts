// Reads the control defaults out of a compiled SuperCollider synthdef (SCgf, big-endian; version 1 counts are
// 16-bit, version 2 counts are 32-bit), so tests check what a bundled player really does by default.

import { readFileSync } from "node:fs";

export function synthdefDefaults(path: string, name: string): Record<string, number> {
  const b = readFileSync(path);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.subarray(0, 4).toString("latin1") !== "SCgf") throw new Error(`${path}: not a synthdef file`);
  const version = dv.getInt32(4, false);
  if (version !== 1 && version !== 2) throw new Error(`${path}: unsupported synthdef version ${version}`);
  let at = 8;
  const count = () => {
    if (version === 1) { const v = dv.getInt16(at, false); at += 2; return v; }
    const v = dv.getInt32(at, false); at += 4; return v;
  };
  const f32 = () => { const v = dv.getFloat32(at, false); at += 4; return v; };
  const pstr = () => { const n = b[at]; at += 1; const s = b.subarray(at, at + n).toString("latin1"); at += n; return s; };
  const defs = dv.getInt16(at, false); at += 2;
  for (let d = 0; d < defs; d++) {
    const defName = pstr();
    const constants = count();
    at += 4 * constants;
    const values = count();
    const params: number[] = [];
    for (let i = 0; i < values; i++) params.push(f32());
    const names = count();
    const out: Record<string, number> = {};
    for (let i = 0; i < names; i++) {
      const key = pstr();
      const index = count();
      out[key] = params[index];
    }
    if (defName === name) return out;
    // Other definitions in the file: their unit generators would have to be skipped, so refuse instead.
    if (defs > 1) throw new Error(`${path}: holds ${defs} definitions; ${name} is not the first`);
    return out;
  }
  throw new Error(`${path}: no synthdef named ${name}`);
}
