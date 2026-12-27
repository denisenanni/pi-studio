import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { USER_PROOF_CASES, USER_PROOF_FILES, userProofProject, userProofTrackId } from "./userSampleProof";
import { sampleSend } from "./sampleControls";
import { exportRb, type SamplePaths } from "./exportRb";
import { serializeProject } from "./projectFile";
import { STREAM_LENGTH } from "../code/random";
import type { TableState } from "../code/randomTable";

// Paths relative to this file, so the tests do not depend on the folder vitest is started from.
const EXPECTED = new URL("./fixtures/user-sample-proof.expected.json", import.meta.url);
const RB = new URL("../../docs/examples/imported-samples.rb", import.meta.url);
const PISTUDIO = new URL("../../docs/examples/imported-samples.pistudio", import.meta.url);
const UPDATE = process.env.UPDATE_PROOF === "1";
// The placeholder home folder the committed copy uses. The runnable copy on the Desktop uses the real paths.
const PLACEHOLDER = "/Users/me/Desktop/pistudio-test";
const DESKTOP = `${process.env.HOME}/Desktop/pistudio-test`;
// A home folder of any user, in any file of the proof. Only /Users/me is allowed. (Repo-wide: task 11.)
const PRIVATE_HOME = /\/Users\/(?!me\/)[^/\s']+|\/home\/[^/\s']+/;
const TABLE = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 2654435761) % 1000003) / 1000003);
const READY: TableState = { status: "ready", table: TABLE };

const pathsIn = (dir: string): SamplePaths => new Map(USER_PROOF_FILES.map((f) => [f.id, `${dir}/${f.fileName}`]));
/** Each hit's send, from the same path playback uses. */
function sent() {
  const p = userProofProject();
  return USER_PROOF_CASES.flatMap((c) => USER_PROOF_FILES.map((f) => {
    const id = userProofTrackId(c, f);
    const t = p.tracks.find((x) => x.id === id)!;
    const r = p.regions.find((x) => x.trackId === id)!;
    const send = sampleSend(t, r.pattern, r.pattern.stepParams[0] ?? {}, p, f.facts);
    return { track: id, label: c.label, sample: f.name, synthdef: send.synthdef, params: send.params, ...(send.rateFactor !== undefined ? { rateFactor: send.rateFactor } : {}) };
  }));
}

describe("the imported-samples proof song", () => {
  it("every case on the mono and on the stereo file, one hit each, at 120 bpm; regions do not overlap", () => {
    const p = userProofProject();
    expect(p.bpm).toBe(120);
    expect(p.tracks).toHaveLength(USER_PROOF_CASES.length * USER_PROOF_FILES.length);
    for (const r of p.regions) expect(r.pattern.activeSteps.filter(Boolean)).toHaveLength(1);
    let next = 0;
    for (const r of p.regions) { expect(r.startBar).toBe(next); next += r.lengthBars; }
    expect(p.lengthBars).toBe(next);
  });

  it("the stretch hits are two bars and the others one, so the stretch changes the rate (0.5 on a 2 s file)", () => {
    const send = sent().find((x) => x.track === "stretch-stereo")!;
    expect(send.params.rate).toBeCloseTo(0.5, 12);
    expect(sent().find((x) => x.track === "stretch-mono")!.params.rate).toBeCloseTo(0.5, 12);
  });

  it("the files' facts are the headers' (88200 frames at 44100 Hz; mono and stereo)", () => {
    expect(USER_PROOF_FILES.map((f) => f.facts)).toEqual([
      { frames: 88200, sample_rate: 44100, channels: 1 },
      { frames: 88200, sample_rate: 44100, channels: 2 },
    ]);
  });

  it("the expected values table is the one committed (regenerate with UPDATE_PROOF=1 after a deliberate change)", () => {
    if (!UPDATE) expect(existsSync(EXPECTED), `${EXPECTED} is missing: regenerate it with UPDATE_PROOF=1`).toBe(true);
    const now = sent();
    if (UPDATE) writeFileSync(EXPECTED, JSON.stringify(now, null, 2) + "\n");
    expect(now).toEqual(JSON.parse(readFileSync(EXPECTED, "utf8")));
  });

  it("the committed .rb plays each file by its full path, one sample line per hit (10), with the placeholder folder", () => {
    const rb = exportRb(userProofProject(), READY, pathsIn(PLACEHOLDER));
    if (UPDATE) {
      writeFileSync(RB, rb);
      writeFileSync(PISTUDIO, serializeProject(userProofProject()));
    }
    expect(readFileSync(RB, "utf8")).toBe(rb);
    expect(rb.match(/^\s*sample '/gm)).toHaveLength(USER_PROOF_CASES.length * USER_PROOF_FILES.length);
    expect(rb).toContain(`sample '${PLACEHOLDER}/Caffè loop.wav'`);
    for (const f of [RB, PISTUDIO, new URL("./fixtures/user-sample-proof.run1.txt", import.meta.url), EXPECTED]) {
      expect(readFileSync(f, "utf8"), String(f)).not.toMatch(PRIVATE_HOME);
    }
  });

  it("the committed .rb is valid Ruby (ruby -c)", () => {
    const dir = mkdtempSync(join(tmpdir(), "rb-proof-"));
    try {
      const file = join(dir, "imported-samples.rb");
      writeFileSync(file, readFileSync(RB, "utf8"));
      const r = spawnSync("ruby", ["-c", file], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Writes the runnable copy on the Desktop (real paths). Only with UPDATE_DESKTOP=1; never committed.
  it.skipIf(process.env.UPDATE_DESKTOP !== "1")("writes the runnable copy to the Desktop", () => {
    writeFileSync(`${DESKTOP}/imported-samples.rb`, exportRb(userProofProject(), READY, pathsIn(DESKTOP)));
  });
});
