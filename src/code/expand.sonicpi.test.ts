// The expansion of docs/examples/code-region.pistudio against Sonic Pi 4.6.0's own log of
// docs/examples/code-region.rb (the listening example, run in Sonic Pi on 2026-12-23).
//
// The pitches come from Sonic Pi's random table, which is not in the repo (its licence is not
// settled). The pitch test runs only where `npm run extract-rand-table` has copied it to
// .engine-cache/; everything else in the log is compared everywhere, with a synthetic table.
//
// The log prints seconds, unrounded: each value is the same double PiStudio computes (times are
// multiples of 0.25; releases are half the code's beats at 120 BPM), so the tolerance only covers
// float noise.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProject } from "../project/projectFile";
import { clearExpansionCache, defaultsOf, expandRegion } from "./expand";
import { STREAM_LENGTH } from "./random";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const TABLE_FILE = new URL("../../.engine-cache/rand-stream.wav", import.meta.url);
const TOLERANCE = 1e-9;

type Logged = { time: number; synth: string; args: Record<string, number> };

/** The log's notes: a `{run: n, time: t}` line, then one `synth :name, {key: value, …}` line. */
function parseLog(text: string): Logged[] {
  const entry = /\{run: \d+, time: ([\d.]+)\}\n └─ synth :(\w+), \{([^}]*)\}/g;
  return [...text.matchAll(entry)].map(([, time, synth, args]) => ({
    time: Number(time),
    synth,
    args: Object.fromEntries(args.split(", ").map((pair) => {
      const [key, value] = pair.split(": ");
      return [key, Number(value)];
    })),
  }));
}

const log = parseLog(read("./fixtures/code-region-sonicpi-4.6.0.log.txt").toString("utf8"));

function expand(table: Float64Array) {
  clearExpansionCache();
  const song = parseProject(read("../../docs/examples/code-region.pistudio").toString("utf8"));
  const r = song.regions[0];
  const track = song.tracks.find((t) => t.id === r.trackId)!;
  const bpb = song.timeSignature[0];
  const exp = expandRegion({
    valid: r.code!.valid, seed: r.code!.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
    synth: track.synth, table,
  });
  return { exp, secondsPerBeat: 60 / song.bpm };
}

/** Every difference from the log: time, synth and each param (pitch only when asked). */
function differences(table: Float64Array, pitch: boolean): string[] {
  const { exp, secondsPerBeat } = expand(table);
  expect(exp.status).toBe("ok");
  expect(exp.passErrors).toEqual([]);
  expect(exp.error).toBeNull();
  expect(exp.events).toHaveLength(log.length);
  const out: string[] = [];
  const check = (i: number, what: string, got: number, want: number) => {
    if (!(Math.abs(got - want) <= TOLERANCE)) out.push(`note ${i + 1} ${what}: ${got}, Sonic Pi ${want}`);
  };
  exp.events.forEach((e, i) => {
    const want = log[i];
    check(i, "time", e.beat * secondsPerBeat, want.time);
    if (e.synth !== want.synth) out.push(`note ${i + 1} synth: ${e.synth}, Sonic Pi ${want.synth}`);
    if (pitch) check(i, "note", e.note, want.args.note);
    const defaults = defaultsOf(e.synth)!;
    for (const [key, value] of Object.entries(want.args)) {
      if (key === "note") continue;
      // Time params are in beats in the expansion (the engine scales them), seconds in the log.
      const isTime = /^(attack|decay|sustain|release)$/.test(key);
      check(i, key, e.params[key] * (isTime ? secondsPerBeat : 1), value);
    }
    // What the log does not print was not given in the code: it must be the synth's default.
    for (const [key, value] of Object.entries(e.params)) {
      if (!(key in want.args)) check(i, `${key} (default)`, value, defaults[key]);
    }
  });
  return out;
}

describe("code-region example against Sonic Pi 4.6.0's log", () => {
  it("reads all 32 notes of the log", () => {
    expect(log).toHaveLength(32);
    expect(log.every((n) => Number.isFinite(n.time) && Number.isFinite(n.args.note) && n.args.release > 0)).toBe(true);
  });

  it("matches time, synth and params (synthetic table: pitch not compared)", () => {
    const table = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007);
    expect(differences(table, false)).toEqual([]);
  });

  // Skipped without the real table: `npm run extract-rand-table`.
  it.skipIf(!existsSync(TABLE_FILE))("matches every pitch too (Sonic Pi's random table)", () => {
    const wav = readFileSync(TABLE_FILE);
    // 16-bit mono PCM after a 44-byte header, value / 32768 (rand_table.rs checks the same file).
    expect(wav.length).toBe(44 + 2 * STREAM_LENGTH);
    const table = new Float64Array(STREAM_LENGTH).map((_, i) => wav.readInt16LE(44 + 2 * i) / 32768);
    expect(differences(table, true)).toEqual([]);
  });
});
