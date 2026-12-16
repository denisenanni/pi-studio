// Reads what a compiled SuperCollider synthdef (.scsyndef, "SCgf" v1/v2) says about itself:
// its name and its parameters with their default values — the exact controls scsynth accepts.
// Only the header part is read (constants, parameters, parameter names), not the UGen graph.

export type SynthDefParam = { key: string; default: number };
export type SynthDefInfo = { name: string; params: SynthDefParam[] };

export function parseScsyndef(bytes: Uint8Array): SynthDefInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => { if (at + n > bytes.length) throw new Error("synthdef file is cut short"); };
  const u8 = () => { need(1); return view.getUint8(at++); };
  const i16 = () => { need(2); const v = view.getInt16(at); at += 2; return v; };
  const i32 = () => { need(4); const v = view.getInt32(at); at += 4; return v; };
  const f32 = () => { need(4); const v = view.getFloat32(at); at += 4; return v; };
  const pstring = () => { const n = u8(); need(n); const s = String.fromCharCode(...bytes.subarray(at, at + n)); at += n; return s; };

  need(4);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "SCgf") throw new Error("not a synthdef file");
  at = 4;
  const version = i32();
  if (version !== 1 && version !== 2) throw new Error(`unknown synthdef version ${version}`);
  const count = version === 1 ? i16 : i32; // v1: 16-bit counts and indices, v2: 32-bit
  if (i16() < 1) throw new Error("no synthdef in the file");
  const name = pstring();
  const constants = count();
  need(constants * 4);
  at += constants * 4;
  const defaults = Array.from({ length: count() }, f32);
  const named = Array.from({ length: count() }, () => ({ key: pstring(), index: count() }));
  const params = named
    .filter((n) => n.index >= 0 && n.index < defaults.length)
    .sort((a, b) => a.index - b.index)
    .map((n) => ({ key: n.key, default: Math.round(defaults[n.index] * 1e6) / 1e6 })); // float32 → clean decimals
  return { name, params };
}
