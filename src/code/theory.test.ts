// Theory functions against Sonic Pi 4.6.0 (paths are under app/server/ruby/lib/sonicpi/).
import { beforeEach, describe, expect, it } from "vitest";
import { noteFromName } from "./theory";
import { compile, newRunState, runPass } from "./interp";
import { CodeError } from "./parser";
import { SpRandom, STREAM_LENGTH } from "./random";
import { clearExpansionCache, expandRegion } from "./expand";

const TABLE = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007);
const run = (code: string) => runPass(compile(code), newRunState(new SpRandom(TABLE, 0)));
const pitches = (code: string) => {
  const r = run(code);
  if (r.error) throw new Error(r.error.message);
  return r.events.map((e) => (e.kind === "note" ? e.note : e.name));
};

beforeEach(() => clearExpansionCache());

describe("note names (note.rb)", () => {
  it("defaults to octave 4 and ignores case", () => {
    expect(["c", "C", "c4", "a", "eb3", "Eb3", "EB3"].map(noteFromName)).toEqual([60, 60, 60, 69, 51, 51, 51]);
  });

  it("reads s as sharp, b and f as flat, and keeps Sonic Pi's cf and bs", () => {
    expect(["cs", "db", "df", "es", "ff", "cf", "bs", "bb", "c-1"].map(noteFromName)).toEqual([61, 61, 61, 65, 64, 59, 72, 70, 0]);
  });

  it("rejects what Sonic Pi's pattern rejects", () => {
    expect(["h4", "c#4", "cx", "", "4"].map(noteFromName)).toEqual([null, null, null, null, null]);
  });

  it("plays symbols and strings", () => {
    expect(pitches('play :c\nplay "e3"\nplay :Fs2')).toEqual([60, 52, 42]);
  });

  // western_theory.rb rest? and note: only the symbols are rests; the string "r" goes to Note and raises.
  it('the string "r" is not a rest', () => {
    expect(run('play "r"').error?.message).toMatch(/unknown note :r/);
  });

  it("an unknown name is an error", () => {
    expect(run("play :zz").error?.message).toMatch(/unknown note :zz/);
  });
});

describe("choose on an empty list (Sonic Pi 4.6.0: core.rb:1037 Array#choose, RingVector#choose)", () => {
  // Probed against Sonic Pi: [].choose is nil (a rest); an empty chord or ring raises ZeroDivisionError.
  // Both draw one random number first, so the draws after them are unchanged.
  it("an empty array gives nil: a rest, not a note", () => {
    const r = run("play choose([])");
    expect(r.error).toBeNull();
    expect(r.events).toEqual([]);
  });

  it("an empty chord raises, as Sonic Pi's does", () => {
    expect(run("play choose(chord(:c, :major, num_octaves: 0))").error?.message).toMatch(/divided by 0/);
    expect(run("play chord(:c, :major, num_octaves: 0).choose").error?.message).toMatch(/divided by 0/);
  });

  it("it uses one draw, so the next draws are the ones Sonic Pi gives", () => {
    const skipped = run("use_random_seed 7\nrrand_i(0, 100)\nplay rrand_i(0, 100)");
    const choosing = run("use_random_seed 7\nchoose([])\nplay rrand_i(0, 100)");
    expect(choosing.events).toEqual(skipped.events);
  });
});

describe("theory functions inside a pass", () => {
  it("choose(...) takes a ring, as .choose does", () => {
    expect([48, 51, 55]).toContain(pitches("play choose(chord(:c3, :minor))")[0]);
  });

  it("an impossible degree is a code error, not a crash", () => {
    expect(run("play degree(1.0/0, :c4, :major)").error?.message).toMatch(/invalid scale degree/);
  });

  it("long inversions count against the step budget", () => {
    const r = run("x = chord_invert(scale(:c, :chromatic, num_octaves: 100), -1000)");
    expect(r.error?.message).toMatch(/too many steps/);
    expect(run("x = chord_invert(chord(:c, :major), 3)").error).toBeNull();
  });
});

describe("# note names are an error in code regions", () => {
  it.each([["play :c#4", ":cs4"], ["play :F#", ":Fs"], ["x = [:a#2, 60]", ":as2"]])("%s suggests %s", (code, suggestion) => {
    expect(() => compile(code)).toThrow(CodeError);
    expect(() => compile(code)).toThrow(`write ${suggestion}`);
  });

  it("suggests only real note names: an accidental before # is left to Ruby's comment rule", () => {
    expect(pitches("x = :as#old\nplay x")).toEqual([70]);
  });

  it("strings too", () => {
    expect(run('play "c#4"').error?.message).toContain("write :cs4");
  });

  it("a # after a space, or after another symbol, is still a comment", () => {
    expect(pitches("play :c # 4\nuse_synth :beep#x\nplay 61")).toEqual([60, 61]);
  });

  it("saved code that no longer parses gives an error, not a crash", () => {
    const r = expandRegion({ valid: "play :c#4", seed: 0, passBeats: 4, regionBeats: 4, synth: "beep", table: TABLE });
    expect(r).toMatchObject({ status: "silent", events: [] });
    expect(r.error).toContain("write :cs4");
  });
});
