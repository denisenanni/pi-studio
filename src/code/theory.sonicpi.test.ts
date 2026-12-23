// Sonic Pi 4.6.0's log, read the way Sonic Pi prints it, against the expansion:
//  - run 6 of docs/examples/theory.rb (fixtures/theory-sonicpi-4.6.0.log.txt): needs Sonic Pi's random table
//    (`npm run extract-rand-table`), since one_in and choose draw from it;
//  - run 7, `play [:e3, :r, :b3]` (fixtures/rests-sonicpi-4.6.0.log.txt): no random draws.
// Both fixtures are transcribed from screenshots, not copied text.
//
// How the log is read:
//  - A chord prints one line with a note list. Sonic Pi prints the chord's amp before it divides it by the
//    list size (sound.rb trigger_chord: printed at 3574, split at 3578-3579, notes at 3582-3586). The list
//    size counts rests (nil). So the expected amp of each note is the logged amp, or the synth's default when
//    the log leaves it out, divided by the list size.
//  - `pitch:` is printed as an argument, but the logged note already has the shift. It is exempt; the note
//    itself is compared, so a missing shift fails.
//  - Every other param printed on one side only fails, except the synth's defaults, which the log leaves out.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProject } from "../project/projectFile";
import { clearExpansionCache, defaultsOf, expandRegion } from "./expand";
import { STREAM_LENGTH } from "./random";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const TABLE_FILE = new URL("../../.engine-cache/rand-stream.wav", import.meta.url);
const TOLERANCE = 1e-9;

type LogNote = { time: number; synth: string; note: number; size: number; args: Record<string, number> };
type Event = { beat: number; synth: string; note: number; params: Record<string, number> };

/** One line's `{key: value, …}`: a value is a number, `nil`, or a `[…]` list (a list's commas are inside it). */
function parseArgs(text: string): Record<string, number | null | (number | null)[]> {
  const pairs: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[") depth++;
    if (text[i] === "]") depth--;
    if (text[i] === "," && depth === 0) { pairs.push(text.slice(start, i)); start = i + 2; }
  }
  pairs.push(text.slice(start));
  const value = (v: string): number | null => (v === "nil" ? null : Number(v));
  return Object.fromEntries(pairs.map((pair) => {
    const colon = pair.indexOf(": ");
    const v = pair.slice(colon + 2).trim();
    return [pair.slice(0, colon), v.startsWith("[") ? v.slice(1, -1).split(", ").map(value) : value(v)];
  }));
}

/** The log's notes in order. A chord is one line: each note of its list is one note, and `size` is the list
 *  length with rests counted. Lines that are not notes (headers, the Starting/Completed lines, # comments) are skipped. */
function parseLog(text: string): LogNote[] {
  const notes: LogNote[] = [];
  let time = NaN;
  for (const line of text.split("\n")) {
    const header = /^\{run: \d+, time: ([\d.]+)\}$/.exec(line);
    if (header) { time = Number(header[1]); continue; }
    const synth = /^ [├└]─ synth :(\w+), \{(.*)\}$/.exec(line);
    if (!synth) continue;
    const { note, ...rest } = parseArgs(synth[2]);
    const list = Array.isArray(note) ? note : [note as number | null];
    for (const v of Object.values(rest)) if (v === null) throw new Error(`a nil argument in the log at t ${time}: the comparison has no value for it`);
    for (const n of list) {
      if (n === null) continue;   // a rest: counted in `size`, not a note
      notes.push({ time, synth: synth[1], note: n, size: list.length, args: rest as Record<string, number> });
    }
  }
  return notes;
}

/** Every difference from the log, in log order. */
function differences(events: Event[], secondsPerBeat: number, log: LogNote[]): string[] {
  const out: string[] = [];
  const check = (i: number, what: string, got: number | undefined, want: number) => {
    if (got === undefined || !(Math.abs(got - want) <= TOLERANCE)) {
      out.push(`note ${i + 1} (t ${log[i].time}) ${what}: ${got}, Sonic Pi ${want}`);
    }
  };
  if (events.length !== log.length) out.push(`${events.length} notes, Sonic Pi ${log.length}`);
  events.slice(0, log.length).forEach((e, i) => {
    const want = log[i];
    const defaults = defaultsOf(e.synth)!;
    check(i, "time", e.beat * secondsPerBeat, want.time);
    if (e.synth !== want.synth) out.push(`note ${i + 1} synth: ${e.synth}, Sonic Pi ${want.synth}`);
    check(i, "note", e.note, want.note);
    // The chord's amp before the split: the logged amp, or the default the log leaves out, over the list size.
    check(i, "amp", e.params.amp, (want.args.amp ?? defaults.amp) / want.size);
    for (const [key, value] of Object.entries(want.args)) {
      if (key === "amp" || key === "pitch") continue;   // pitch: exempt, the note carries it
      const isTime = /^(attack|decay|sustain|release)$/.test(key);
      check(i, key, e.params[key] === undefined ? undefined : e.params[key] * (isTime ? secondsPerBeat : 1), value);
    }
    for (const [key, value] of Object.entries(e.params)) {
      if (key === "amp" || key in want.args) continue;
      check(i, `${key} (default)`, value, defaults[key]);
    }
  });
  return out;
}

const syntheticTable = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007);

describe("run 6 of docs/examples/theory.rb against Sonic Pi 4.6.0's log", () => {
  const log = parseLog(read("./fixtures/theory-sonicpi-4.6.0.log.txt"));

  it("reads 50 notes from the 36 lines (a chord counts once per note)", () => {
    expect(log).toHaveLength(50);
    expect(log.every((n) => Number.isFinite(n.time) && Number.isFinite(n.note))).toBe(true);
  });

  it.skipIf(!existsSync(TABLE_FILE))("matches every note, with Sonic Pi's random table", () => {
    clearExpansionCache();
    const song = parseProject(read("../../docs/examples/theory.pistudio"));
    const r = song.regions[0];
    const track = song.tracks.find((t) => t.id === r.trackId)!;
    const bpb = song.timeSignature[0];
    const wav = readFileSync(TABLE_FILE);
    expect(wav.length).toBe(44 + 2 * STREAM_LENGTH);
    const table = new Float64Array(STREAM_LENGTH).map((_, i) => wav.readInt16LE(44 + 2 * i) / 32768);
    const exp = expandRegion({
      valid: r.code!.valid, seed: r.code!.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
      synth: track.synth, table,
    });
    expect(exp.status).toBe("ok");
    expect(exp.error).toBeNull();
    expect(exp.passErrors).toEqual([]);
    expect(differences(exp.events, 60 / song.bpm, log)).toEqual([]);
  });
});

describe("run 7 of Sonic Pi 4.6.0: play [:e3, :r, :b3]", () => {
  const log = parseLog(read("./fixtures/rests-sonicpi-4.6.0.log.txt"));

  it("the log's list has a rest in it: 2 notes, a list of 3", () => {
    expect(log.map((n) => [n.note, n.size])).toEqual([[52, 3], [59, 3]]);
  });

  it("the rest is not played, and it counts in the amp split", () => {
    clearExpansionCache();
    const exp = expandRegion({ valid: "play [:e3, :r, :b3]", seed: 0, passBeats: 1, regionBeats: 1, synth: "beep", table: syntheticTable });
    expect(exp.error).toBeNull();
    expect(exp.events.map((e) => e.note)).toEqual([52, 59]);
    expect(exp.events.map((e) => e.params.amp)).toEqual([1 / 3, 1 / 3]);
    expect(differences(exp.events, 1, log)).toEqual([]);
  });
});
