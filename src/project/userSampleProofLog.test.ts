// The Sonic Pi 4.6.0 log of the imported-samples proof (the runnable .rb on the Desktop), compared with what the code
// sends for each hit. The log is the only outside reference: the expected values come from sampleSend, not from the
// committed table, so regenerating that table (UPDATE_PROOF=1) cannot make this test pass. Sonic Pi logs envelope
// times in seconds, not beats, and echoes rpitch and beat_stretch from the call. Both sides are rounded to the log's
// four decimals. Paths are shown with the home folder as ~ (the log's own form).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { USER_PROOF_FILES, userProofProject } from "./userSampleProof";
import { sampleSend } from "./sampleControls";

const LOG = new URL("./fixtures/user-sample-proof.run1.txt", import.meta.url);
const SHOWN_DIR = "~/Desktop/pistudio-test";
const BPM = 120;
const BEATS_PER_BAR = 4;
const SECONDS_PER_BEAT = 60 / BPM;
const SECONDS_PER_BAR = BEATS_PER_BAR * SECONDS_PER_BEAT;
const ENVELOPE = ["attack", "decay", "release", "sustain"];

type Hit = { time: number; path: string; opts: Record<string, number> };

const round4 = (n: number) => Number(n.toFixed(4));
const roundAll = (h: Hit) => ({ time: h.time, path: h.path, opts: Object.fromEntries(Object.entries(h.opts).map(([k, v]) => [k, round4(v)])) });

function parseLog(text: string): Hit[] {
  const re = /\{run: 1, time: ([\d.]+)\}\s*└─ sample "([^"]*)",\s*"([^"]+)"(?:, \{([^}]*)\})?/g;
  const out: Hit[] = [];
  for (const m of text.matchAll(re)) {
    const opts: Record<string, number> = {};
    if (m[4]) for (const pair of m[4].split(", ")) { const [k, v] = pair.split(": "); opts[k] = Number(v); }
    out.push({ time: Number(m[1]), path: `${m[2]}/${m[3]}`, opts });
  }
  return out;
}

/** One hit per region, in time order: its start (bar × 2 s), its file, and the options Sonic Pi logs for it. */
const expected: Hit[] = (() => {
  const p = userProofProject();
  return [...p.regions].sort((a, b) => a.startBar - b.startBar).map((r) => {
    const t = p.tracks.find((x) => x.id === r.trackId)!;
    const f = USER_PROOF_FILES.find((x) => x.id === t.sample)!;
    const send = sampleSend(t, r.pattern, r.pattern.stepParams[0] ?? {}, p, f.facts);
    const opts: Record<string, number> = {};
    for (const [k, v] of Object.entries(send.params)) opts[k] = ENVELOPE.includes(k) ? v * SECONDS_PER_BEAT : v;
    if (t.params.rpitch !== undefined) opts.rpitch = t.params.rpitch;
    if (t.stretch) opts.beat_stretch = r.lengthBars * BEATS_PER_BAR;
    return { time: r.startBar * SECONDS_PER_BAR, path: `${SHOWN_DIR}/${f.fileName}`, opts };
  });
})();

const log = readFileSync(LOG, "utf8");

describe("the Sonic Pi log of the imported-samples proof", () => {
  it("has one timed entry per hit (10) and one load per file (2)", () => {
    expect(parseLog(log)).toHaveLength(expected.length);
    expect(expected).toHaveLength(10);
    expect(log.match(/=> Loaded sample /g)).toHaveLength(USER_PROOF_FILES.length);
  });

  it("every entry matches the expected values: time, file and options, at the log's four decimals", () => {
    expect(parseLog(log).map(roundAll)).toEqual(expected.map(roundAll));
  });
});
