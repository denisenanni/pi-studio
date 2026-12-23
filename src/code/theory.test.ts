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

// Chords in play (lang/sound.rb: play with a list calls trigger_chord, play_chord 1368-1375). Probed against
// Sonic Pi: a nil or :r inside the list is a rest (no error); the amp is split by the list's size, rests
// included (trigger_chord 3577-3579); an empty list plays nothing; pitch: is added to each note (4155).
describe("chords in play", () => {
  const ev = (code: string) => {
    const r = run(code);
    if (r.error) throw new Error(r.error.message);
    return r.events.map((e) => (e.kind === "note" ? { note: e.note, amp: e.opts.amp, opts: e.opts, beat: e.beat } : null));
  };

  it("play [list] plays each note at once, with the amp split between them", () => {
    expect(ev("play [60, 64]")).toEqual([
      { note: 60, amp: 0.5, opts: { amp: 0.5 }, beat: 0 },
      { note: 64, amp: 0.5, opts: { amp: 0.5 }, beat: 0 },
    ]);
  });

  it("a given amp is split too", () => {
    expect(ev("play [60, 64], amp: 0.8").map((e) => e?.amp)).toEqual([0.4, 0.4]);
  });

  it("a rest inside the list is skipped, and still counts for the amp split", () => {
    expect(ev("play [60, nil, 64]").map((e) => [e?.note, e?.amp])).toEqual([[60, 1 / 3], [64, 1 / 3]]);
    expect(ev("play [60, :r]").map((e) => [e?.note, e?.amp])).toEqual([[60, 0.5]]);
  });

  it("an empty list plays nothing and is not an error", () => {
    expect(ev("play []")).toEqual([]);
  });

  it("a chord from chord() plays as a list", () => {
    expect(ev("play chord(:c, :major)").map((e) => e?.note)).toEqual([60, 64, 67]);
  });

  it("a list may hold note names", () => {
    expect(ev("play [:c4, :e4]").map((e) => e?.note)).toEqual([60, 64]);
  });

  it("two identical notes at the same time both play", () => {
    expect(ev("play [60, 60]").map((e) => e?.note)).toEqual([60, 60]);
  });

  it("play_chord plays a list the same way", () => {
    expect(ev("play_chord([60, 64, 67])").map((e) => [e?.note, e?.amp])).toEqual([[60, 1 / 3], [64, 1 / 3], [67, 1 / 3]]);
    expect(ev("play_chord([60, 64], amp: 1)").map((e) => e?.amp)).toEqual([0.5, 0.5]);
    expect(ev("play_chord([60, 64], pitch: 12)").map((e) => e?.note)).toEqual([72, 76]);
  });

  it("play_chord needs a list", () => {
    expect(run("play_chord(60)").error?.message).toMatch(/play_chord expects a list/);
  });

  it("pitch: moves the note, for one note and for a chord", () => {
    const one = ev("play 60, pitch: 2");
    expect(one).toEqual([{ note: 62, amp: undefined, opts: {}, beat: 0 }]);
    expect(ev("play [60, 64], pitch: -12").map((e) => e?.note)).toEqual([48, 52]);
  });

  it("a ring plays as a chord, and a ticked ring plays one note", () => {
    expect(ev("play ring(60, 64)").map((e) => [e?.note, e?.amp])).toEqual([[60, 0.5], [64, 0.5]]);
    expect(ev("play_chord(ring(60, 64))").map((e) => e?.note)).toEqual([60, 64]);
    expect(ev("play ring(60, 64, 67).tick").map((e) => e?.note)).toEqual([60]);
  });

  it("a chord's amp is 1 over its size whatever the synth's default (sound.rb 3578: amp || 1.0)", () => {
    // normalise_args! fills no absent defaults, so the synth's own default amp (gabberkick: 0.5) is not used.
    expect(ev("use_synth :gabberkick\nplay [60]")[0]?.amp).toBe(1);
    expect(ev("use_synth :gabberkick\nplay 60")[0]?.amp).toBeUndefined();
  });

  it("a single note keeps the full amp (no split)", () => {
    expect(ev("play 60, amp: 0.8")[0]?.amp).toBe(0.8);
  });
});

// duration: (lang/sound.rb calculate_sustain! 3708-3718): with no sustain:, sustain is the duration less the
// attack, decay and release given (absent ones count 0), never below 0. play_pattern_timed (1278-1291):
// each note lasts its time from the ring of times (which repeats), and the thread sleeps that long.
describe("duration: and play_pattern_timed", () => {
  const notes = (code: string) => {
    const r = run(code);
    if (r.error) throw new Error(r.error.message);
    return r.events.map((e) => (e.kind === "note" ? { note: e.note, beat: e.beat, opts: e.opts } : null));
  };

  it("duration: sets the sustain and is not passed on", () => {
    expect(notes("play 60, duration: 2")[0]?.opts).toEqual({ sustain: 2 });
  });

  it("the release given is taken off the duration (sound.rb 3715 uses release)", () => {
    expect(notes("play 60, duration: 2, release: 0.5")[0]?.opts).toEqual({ release: 0.5, sustain: 1.5 });
  });

  it("the attack and decay given are taken off too, and the sustain never goes below 0", () => {
    expect(notes("play 60, duration: 2, attack: 0.5, decay: 0.25, release: 0.5")[0]?.opts.sustain).toBe(0.75);
    expect(notes("play 60, duration: 0.5, attack: 1")[0]?.opts.sustain).toBe(0);
  });

  it("a sustain given wins over duration:, and duration: stays (calculate_sustain! deletes it only when it computes one, sound.rb 3710)", () => {
    expect(notes("play 60, duration: 1, sustain: 3")[0]?.opts).toEqual({ sustain: 3, duration: 1 });
  });

  it("duration: must be a number", () => {
    expect(run('play 60, duration: "long"').error?.message).toMatch(/duration must be a number/);
  });

  it("play_pattern_timed plays each note for its time, and the times ring repeats", () => {
    const e = notes("play_pattern_timed([60, 62, 64], [1, 0.5])");
    expect(e.map((x) => [x?.note, x?.beat])).toEqual([[60, 0], [62, 1], [64, 1.5]]);
    expect(e.map((x) => x?.opts.sustain)).toEqual([1, 0.5, 1]);
  });

  it("a single time applies to every note, and a chord in the list plays as a chord", () => {
    expect(notes("play_pattern_timed([60, 62], 1)").map((x) => x?.beat)).toEqual([0, 1]);
    expect(notes("play_pattern_timed([[60, 64]], [2])").map((x) => x?.note)).toEqual([60, 64]);
  });

  it("the thread sleeps the sum of the times (a note after the pattern starts at the next beat)", () => {
    expect(run("play_pattern_timed([60, 62], [1, 0.5])\nplay 70").events.at(-1)?.beat).toBe(1.5);
  });

  it("a non-number attack, decay or release is an error, as Sonic Pi's arithmetic would fail on it", () => {
    expect(run("play 60, duration: 2, release: :slow").error?.message).toMatch(/release must be a number/);
    expect(run('play 60, duration: 2, attack: "x"').error?.message).toMatch(/attack must be a number/);
  });

  // Sonic Pi only reads the times it uses: an empty list and an unused time raise nothing (play_pattern_timed
  // 1278-1291, and ring indexing), so a bad time is an error only where it is played.
  it("an empty notes list ignores the times, and an unused time is not checked", () => {
    expect(run("play_pattern_timed([], [-1])").error).toBeNull();
    expect(run("play_pattern_timed([60], [1, -1])").error).toBeNull();
  });

  it("an overrun caused by play_pattern_timed points at that call", () => {
    const r = runPass(compile("play 60\nsleep 1.5\nplay_pattern_timed([60, 62], [1, 1])"), newRunState(new SpRandom(TABLE, 0)), 2);
    expect(r.error?.message).toMatch(/code lasts 3.5 beats, pass is 2 beats/);
    expect(r.error).toMatchObject({ line: 3, col: 1 });
  });

  it("errors: notes must be a list, the times must not be empty, a time must not be negative", () => {
    expect(run("play_pattern_timed(60, [1])").error?.message).toMatch(/play_pattern_timed expects a list/);
    expect(run("play_pattern_timed([60], [])").error?.message).toMatch(/at least one time/);
    expect(run("play_pattern_timed([60], [-1])").error?.message).toMatch(/zero or more/);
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

describe("one_in draws as Sonic Pi's does (lang/core.rb one_in: rrand_i(1, num) == 1)", () => {
  // The next draws after one_in are compared with the draws Sonic Pi makes: one_in 1 draws nothing (rrand_i
  // of equal bounds returns at once); one_in 2 is rrand_i(1, 2), one draw; num below 1 is false, no draw.
  const after = (code: string) => run(`use_random_seed 7\n${code}\nplay rrand_i(0, 100)`).events;
  it("one_in 1 draws nothing", () => {
    expect(after("one_in(1)")).toEqual(after(""));
  });
  it("one_in 2 draws as rrand_i(1, 2)", () => {
    expect(after("one_in(2)")).toEqual(after("rrand_i(1, 2)"));
  });
  it("a bound below 1 is false and draws nothing", () => {
    expect(after("one_in(0)")).toEqual(after(""));
    expect(after("one_in(0.5)")).toEqual(after(""));
  });
  it("uses the whole part of a float", () => {
    expect(after("one_in(2.9)")).toEqual(after("one_in(2)"));
  });
});

describe("spread and knit", () => {
  it("an all-accent or no-accent spread returns early, so rotate does not loop", () => {
    expect(run("x = spread(0, 4, rotate: 1)").error).toBeNull();
    expect(pitches("play 60 if spread(0, 4).choose")).toEqual([]);
  });

  it("a negative accent count is an error, as Sonic Pi's negative argument (it used to loop forever)", () => {
    expect(run("x = spread(-1, 4)").error?.message).toMatch(/num_accents must be 0 or more/);
  });

  it("a rotation beyond the limit is an error (a deviation: Sonic Pi has no limit)", () => {
    expect(run("x = spread(3, 8, rotate: 1001)").error?.message).toMatch(/rotate must be within 1000/);
  });

  it("an all-accent spread with a rotation is unchanged", () => {
    expect(run("spread(4, 4, rotate: 2).each { |b| play 60 if b }").events.length).toBe(4);
  });

  it("knit's total counts against the step budget, so a huge count is an error", () => {
    expect(run("x = knit(60, 10000000)").error?.message).toMatch(/too many steps/);
    expect(run("x = knit(60, 3, 64, 2)").error).toBeNull();
  });

  it("a pattern longer than the limit is an error, not a stall", () => {
    expect(run("x = spread(3, 5000)").error?.message).toMatch(/spread size must be at most 4096/);
    expect(run("x = spread(3, 4096)").error).toBeNull();
  });

  it("each and map on a ring play and build from every item", () => {
    expect(pitches("chord(:c, :major).each { |x| play x }")).toEqual([60, 64, 67]);
    expect(pitches("play chord(:c, :major).map { |x| x + 12 }[0]")).toEqual([72]);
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
  it.each([["play :c#4", ":cs4"], ["play :F#", ":Fs"], ["x = [:a#2, 60]", ":as2"], ["play :cs#4", ":cs4"], ["play :eb#3", ":eb3"]])("%s suggests %s", (code, suggestion) => {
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
