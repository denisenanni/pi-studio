// The synth catalog must say exactly what the bundled synthdefs say: regenerated from them here,
// compared with the committed JSON (UPDATE_CATALOG=1 npm test rewrites it).
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseScsyndef } from "./scsyndef";
import { CATALOG, instrumentName } from "./synthCatalog";

const DEFS = join(__dirname, "../../src-tauri/resources/engine/synthdefs");
const JSON_PATH = join(__dirname, "synthCatalog.json");

function fromSynthdefs() {
  return readdirSync(DEFS).sort().flatMap((f) => {
    const name = instrumentName(f);
    if (!name) return [];
    const info = parseScsyndef(new Uint8Array(readFileSync(join(DEFS, f))));
    return [{ name, params: info.params }];
  });
}

describe("synth catalog", () => {
  it("matches the bundled synthdefs exactly", () => {
    const fresh = fromSynthdefs();
    if (process.env.UPDATE_CATALOG) writeFileSync(JSON_PATH, JSON.stringify(fresh, null, 2) + "\n");
    expect(JSON.parse(readFileSync(JSON_PATH, "utf8"))).toEqual(fresh);
  });
  it("lists only instruments, each with a synthdef file", () => {
    expect(CATALOG.length).toBeGreaterThan(40);
    for (const s of CATALOG) expect(existsSync(join(DEFS, `sonic-pi-${s.name}.scsyndef`)), s.name).toBe(true);
    const names = CATALOG.map((s) => s.name);
    for (const plumbing of ["recorder", "basic_mixer", "amp_stereo_monitor", "stereo_player", "fx_reverb", "sc808_snare", "live_audio"]) {
      expect(names).not.toContain(plumbing);
    }
    for (const instrument of ["prophet", "bass_foundation", "piano", "kalimba", "hoover", "tb303"]) expect(names).toContain(instrument);
  });
  it("tells instrument synthdef files from the rest", () => {
    expect(instrumentName("sonic-pi-piano.scsyndef")).toBe("piano");
    expect(instrumentName("sonic-pi-fx_echo.scsyndef")).toBeNull();
    expect(instrumentName("sonic-pi-live_audio_mono.scsyndef")).toBeNull();
    expect(instrumentName("gated.scsyndef")).toBeNull();
  });
});
