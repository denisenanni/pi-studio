import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROOF_CASES, PROOF_SAMPLES, proofProject, proofTrackId } from "./sampleProof";
import { sampleSend } from "./sampleControls";
import { exportRb } from "./exportRb";
import { serializeProject } from "./projectFile";
import { ALL_SAMPLES } from "../data/samples";
import { STREAM_LENGTH } from "../code/random";
import type { TableState } from "../code/randomTable";

const EXPECTED = "src/project/fixtures/sample-proof.expected.json";
const RB = "docs/examples/sample-controls.rb";
const PISTUDIO = "docs/examples/sample-controls.pistudio";
const UPDATE = process.env.UPDATE_PROOF === "1";
// The export has no code regions here, so the random table is only a placeholder of the right size.
const TABLE = (() => {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
})();
const READY: TableState = { status: "ready", table: TABLE };
/** Length, rate and channels from a FLAC file's STREAMINFO block (the first 18 bytes after the 4-byte marker). */
function flacInfo(path: string): { frames: number; sample_rate: number; channels: number } {
  const b = readFileSync(path).subarray(0, 42);
  if (b.subarray(0, 4).toString("latin1") !== "fLaC") throw new Error(`${path} is not FLAC`);
  const v = b.readBigUInt64BE(18);
  return {
    sample_rate: Number((v >> 44n) & 0xfffffn),
    channels: Number((v >> 41n) & 0x7n) + 1,
    frames: Number(v & 0xfffffffffn),
  };
}
/** The file's save time is fixed, so the committed example does not change on every run. */
const stable = (s: string) => s.replace(/"savedAt": "[^"]*"/, '"savedAt": "1970-01-01T00:00:00.000Z"');

/** What each proof track sends, from the same path playback uses (sampleSend). */
function sent() {
  const p = proofProject();
  return PROOF_CASES.flatMap((c) => PROOF_SAMPLES.map((s) => {
    const id = proofTrackId(c, s);
    const t = p.tracks.find((x) => x.id === id)!;
    const r = p.regions.find((x) => x.trackId === id)!;
    const send = sampleSend(t, r.pattern, r.pattern.stepParams[0] ?? {}, p, s);
    return { track: id, label: c.label, sample: s.name, synthdef: send.synthdef, params: send.params, ...(send.rateFactor !== undefined ? { rateFactor: send.rateFactor } : {}) };
  }));
}

describe("the proof song", () => {
  it("has every case on a mono and a stereo sample, one hit each, one bar per hit, at 120 bpm", () => {
    const p = proofProject();
    expect(p.bpm).toBe(120);
    expect(p.tracks).toHaveLength(PROOF_CASES.length * 2);
    expect(p.regions.map((r) => r.startBar)).toEqual(p.tracks.map((_, i) => i));
    for (const r of p.regions) expect(r.pattern.activeSteps.filter(Boolean)).toHaveLength(1);
  });

  it("the samples are bundled, and their length, rate and channels are the ones the proof assumes", () => {
    for (const s of PROOF_SAMPLES) {
      expect(ALL_SAMPLES.map((x) => x.name)).toContain(s.name);
      const file = `src-tauri/resources/engine/samples/${s.name}.flac`;
      expect(existsSync(file), `${file} is missing`).toBe(true);
      expect(flacInfo(file)).toEqual({ frames: s.frames, sample_rate: s.sample_rate, channels: s.channels });
    }
  });

  it("a stereo stretched loop fills one bar: 2 s at 120 bpm, so its rate is its length over 2 s", () => {
    const send = sent().find((x) => x.track === "stretch-stereo")!;
    expect(send.params.rate).toBeCloseTo(77321 / 44100 / 2, 12);
  });

  it("negative rate, rpitch and stretch combine as Sonic Pi's normalise does: -0.5 × stretch × 2^(-5/12)", () => {
    const send = sent().find((x) => x.track === "stretch-pitch-reverse-stereo")!;
    expect(send.params.rate).toBeCloseTo(-0.5 * (77321 / 44100 / 2) * 2 ** (-5 / 12), 12);
    expect(send.params.rate as number).toBeLessThan(0);
  });

  it("the sum rpitch (track +3 with hit +2) is +5 semitones on the rate", () => {
    const send = sent().find((x) => x.track === "rpitch-mono")!;
    expect(send.params.rate).toBeCloseTo(2 ** (5 / 12), 12);
  });

  it("start and finish use the complex player on a mono and a stereo sample", () => {
    expect(sent().find((x) => x.track === "window-mono")!.synthdef).toBe("sonic-pi-mono_player");
    expect(sent().find((x) => x.track === "window-stereo")!.synthdef).toBe("sonic-pi-stereo_player");
  });

  it("the basic cases use the basic player for each channel count", () => {
    expect(sent().find((x) => x.track === "rate-mono")!.synthdef).toBe("sonic-pi-basic_mono_player");
    expect(sent().find((x) => x.track === "rate-stereo")!.synthdef).toBe("sonic-pi-basic_stereo_player");
  });

  it("the expected values table is the one committed (regenerate with UPDATE_PROOF=1 after a deliberate change)", () => {
    // Never written by a plain run: a missing table fails, so the check cannot compare the code with itself.
    expect(existsSync(EXPECTED), `${EXPECTED} is missing: regenerate it with UPDATE_PROOF=1`).toBe(true);
    const now = sent();
    if (UPDATE) writeFileSync(EXPECTED, JSON.stringify(now, null, 2) + "\n");
    expect(now).toEqual(JSON.parse(readFileSync(EXPECTED, "utf8")));
  });

  it("the committed .rb and .pistudio are the code's export (regenerate with UPDATE_PROOF=1)", () => {
    const p = proofProject();
    const rb = exportRb(p, READY);
    const file = stable(serializeProject(p));
    if (UPDATE) {
      writeFileSync(RB, rb);
      writeFileSync(PISTUDIO, file);
    }
    expect(readFileSync(RB, "utf8")).toBe(rb);
    expect(stable(readFileSync(PISTUDIO, "utf8"))).toBe(file);
  });
});
