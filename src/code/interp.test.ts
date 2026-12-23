import { describe, expect, it } from "vitest";
import { SpRandom, STREAM_LENGTH } from "./random";
import { noteFromName } from "./theory";
import { compile, newRunState, passAt, passLengthWarning, runPass, runPasses, type Event, type RunState } from "./interp";

// Synthetic random table: a fixed pseudo-random sequence in [0, 1), not Sonic Pi's (not in the repo).
function table(): Float64Array {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
}

function fresh(seed = 0): RunState {
  return newRunState(new SpRandom(table(), seed));
}

function play(code: string, state = fresh()): Event[] {
  const r = runPass(compile(code), state);
  if (r.error) throw new Error(`pass failed: ${r.error.message}`);
  return r.events;
}

const notes = (es: Event[]) => es.filter((e) => e.kind === "note").map((e) => [e.beat, e.kind === "note" ? e.note : 0]);

describe("timing", () => {
  it("plays at the current beat and sleep advances it", () => {
    const es = play("play 60\nsleep 0.5\nplay 62\nsleep 1.5");
    expect(notes(es)).toEqual([[0, 60], [0.5, 62]]);
    expect(runPass(compile("sleep 2"), fresh()).beats).toBe(2);
  });

  it("rejects negative sleep with its position", () => {
    const r = runPass(compile("play 60\nsleep -1"), fresh());
    expect(r.error).toMatchObject({ line: 2, col: 1 });
    expect(r.error?.message).toMatch(/sleep expects/);
    expect(r.events).toEqual([]);   // a runtime error silences the pass
  });
});

describe("play and sample", () => {
  it("uses the default synth beep, and use_synth changes it", () => {
    expect((play("play 60")[0] as { synth: string }).synth).toBe("beep");
    expect((play("use_synth :prophet\nplay 60")[0] as { synth: string }).synth).toBe("prophet");
  });

  it("reads note names as MIDI (:c4 is 60) and treats :r and nil as rests", () => {
    expect(noteFromName("c4")).toBe(60);
    expect(noteFromName("a4")).toBe(69);
    expect(noteFromName("fs3")).toBe(54);
    expect(noteFromName("zz9")).toBeNull();
    expect(notes(play("play :e3\nplay :r\nplay nil\nplay 64"))).toEqual([[0, 52], [0, 64]]);
  });

  it("passes options as a hash", () => {
    const e = play("play 60, amp: 0.5, release: 2")[0] as { opts: Record<string, unknown> };
    expect(e.opts).toEqual({ amp: 0.5, release: 2 });
  });

  it("samples by name with options", () => {
    const e = play("sample :bd_haus, amp: 2")[0];
    expect(e).toMatchObject({ kind: "sample", name: "bd_haus", opts: { amp: 2 } });
  });

  it("rejects play with an unknown note name", () => {
    expect(runPass(compile("play :h9"), fresh()).error?.message).toMatch(/unknown note :h9/);
  });
});

describe("with_fx", () => {
  it("tags the events inside the block with the effect, and pops it after", () => {
    const es = play("with_fx :reverb do\n  play 60\nend\nplay 62");
    expect(es[0]).toMatchObject({ note: 60, fx: ["reverb"] });
    expect(es[1]).toMatchObject({ note: 62, fx: [] });
  });

  it("nests effects", () => {
    const es = play("with_fx :echo do\n  with_fx :reverb do\n    play 60\n  end\nend");
    expect(es[0]).toMatchObject({ fx: ["echo", "reverb"] });
  });
});

describe("random draws", () => {
  it("rrand, rrand_i, rand and choose draw from the seeded stream in order", () => {
    const ref = new SpRandom(table(), 42);
    const want = [ref.rrand(0, 10), ref.rrandI(60, 64), ref.rand(2), ref.choose([1, 2, 3])];
    const got = play("use_random_seed 42\nplay rrand(0, 10)\nplay rrand_i(60, 64)\nplay rand(2)\nplay [1, 2, 3].choose")
      .map((e) => (e.kind === "note" ? e.note : 0));
    expect(got).toEqual(want);
  });

  it("use_random_seed restarts the draw counter, even mid-stream", () => {
    const state = fresh(0);
    const prog = compile("use_random_seed 7\nplay rrand_i(0, 100)");
    const a = runPass(prog, state).events;
    runPass(compile("play rrand_i(0, 100)"), state);   // advance the counter
    const b = runPass(prog, state).events;
    expect(b).toEqual(a);
  });

  it("choose on a range picks from its values", () => {
    const e = play("use_random_seed 3\nplay (60..64).choose")[0] as { note: number };
    expect([60, 61, 62, 63, 64]).toContain(e.note);
  });
});

describe("passes and the draw counter (approved: counter runs across passes)", () => {
  const prog = compile("play rrand_i(60, 72)\nsleep 1\nplay [60, 64, 67].choose\nsleep 1");

  it("the counter keeps running: consecutive passes differ", () => {
    const state = fresh(5);
    const [p0, p1] = runPasses(prog, state, 2);
    expect(p0.events).not.toEqual(p1.events);
  });

  it("a pass lasts its sleeps, and the draws persist in the state", () => {
    const state = fresh(5);
    const r = runPass(prog, state);
    expect(r.beats).toBe(2);
    expect(runPass(prog, state).events).not.toEqual(r.events);
  });

  it("playing from pass 5 gives the same notes as playing through to it", () => {
    const through = runPasses(prog, fresh(9), 6)[5];
    const located = passAt(prog, fresh(9), 5);
    expect(located.events).toEqual(through.events);
    expect(located.events.length).toBeGreaterThan(0);
  });

  it("locating to a later pass does not depend on skipping earlier ones", () => {
    const skipped = passAt(prog, fresh(9), 0);
    const first = runPass(prog, fresh(9));
    expect(skipped.events).toEqual(first.events);
  });
});

describe("control flow and expressions", () => {
  it("loops with times and each", () => {
    expect(notes(play("3.times do |i|\n  play 60 + i\n  sleep 1\nend"))).toEqual([[0, 60], [1, 61], [2, 62]]);
    expect(notes(play("[60, 64].each do |n|\n  play n\n  sleep 0.5\nend"))).toEqual([[0, 60], [0.5, 64]]);
  });

  it("maps over an array", () => {
    expect(notes(play("[60, 62].map { |n| n + 1 }.each { |n| play n }"))).toEqual([[0, 61], [0, 63]]);
  });

  it("if, elsif, else and unless, and the modifier form", () => {
    expect(notes(play("x = 2\nif x == 1\n  play 60\nelsif x == 2\n  play 62\nelse\n  play 64\nend"))).toEqual([[0, 62]]);
    expect(notes(play("unless false\n  play 61\nend"))).toEqual([[0, 61]]);
    expect(notes(play("play 70 if false\nplay 71"))).toEqual([[0, 71]]);
  });

  it("arithmetic follows precedence and Ruby's modulo", () => {
    expect(notes(play("play 2 + 3 * 4"))).toEqual([[0, 14]]);
    expect(notes(play("play -7 % 3"))).toEqual([[0, 2]]);
  });

  it("locals, compound assignment and ranges", () => {
    expect(notes(play("x = 1\nx += 2\nplay x"))).toEqual([[0, 3]]);
    expect(notes(play("play (60..62).to_a.last"))).toEqual([[0, 62]]);
    expect(notes(play("(1...3).each { |i| play 60 + i }"))).toEqual([[0, 61], [0, 62]]);
  });

  it("ignores comments", () => {
    expect(notes(play("# a comment\nplay 60 # trailing\n"))).toEqual([[0, 60]]);
  });
});

describe("errors", () => {
  it("reports an undefined name with its position", () => {
    const r = runPass(compile("play 60\nplay wibble"), fresh());
    expect(r.error).toMatchObject({ line: 2, col: 6 });
    expect(r.error?.message).toMatch(/undefined local variable or method 'wibble'/);
  });

  it("reports a syntax error from the parser, with its position", () => {
    expect(() => compile("play 60\nplay 1 +\n")).toThrow(/^3:1: unexpected end of code/);   // `+` continues onto the next line
  });

  it("an error silences only its pass", () => {
    const state = fresh(1);
    const [bad, good] = runPasses(compile("play 60\nsleep 1\nplay wibble"), state, 1)
      .concat(runPasses(compile("play 62\nsleep 1"), state, 1));
    expect(bad.error).not.toBeNull();
    expect(bad.events).toEqual([]);
    expect(good.error).toBeNull();
    expect(good.events.length).toBe(1);
  });
});

describe("review fixes (2026-12-21)", () => {
  it("integer division floors, as Ruby does; float division does not", () => {
    expect(notes(play("play 10 + -5/2"))).toEqual([[0, 7]]);   // -5/2 is -3 in Ruby
    expect(notes(play("play 5/2"))).toEqual([[0, 2]]);
    expect(notes(play("play 5.0/2"))).toEqual([[0, 2.5]]);
  });

  it("a local followed by a spaced minus is subtraction, not a method call", () => {
    expect(notes(play("x = 5\nplay x -1"))).toEqual([[0, 4]]);
  });

  it("modulo by zero is an error, not NaN", () => {
    expect(runPass(compile("play 5 % 0"), fresh()).error?.message).toMatch(/divided by 0/);
  });

  it("a huge loop is stopped with an error, quickly", () => {
    const t = Date.now();
    // An empty-ish body: no notes, so the iteration cap (not the note cap) stops it.
    const r = runPass(compile("1000000.times do\n  nil\nend"), fresh());
    expect(r.error?.message).toMatch(/too many iterations/);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("review fixes (2026-12-21, second round)", () => {
  it("`x!=y` with no spaces is a comparison, not `x!` then `=`", () => {
    expect(notes(play("x = 1\nif x!=1\n  play 60\nend"))).toEqual([]);   // x != 1 is false
    expect(notes(play("x = 1\nif x!=2\n  play 61\nend"))).toEqual([[0, 61]]);
  });

  it("first(n) and last(n) return n elements", () => {
    expect(notes(play("[60, 62, 64].first(2).each { |n| play n }"))).toEqual([[0, 60], [0, 62]]);
    expect(notes(play("[60, 62, 64].last(2).each { |n| play n }"))).toEqual([[0, 62], [0, 64]]);
  });

  it("a range with a float start cannot be iterated, as in Ruby", () => {
    const r = runPass(compile("(1.5..3).each do |x|\n  play x\nend"), fresh());
    expect(r.error?.message).toMatch(/can't iterate from Float/);
    expect(r.events).toEqual([]);
  });
});

describe("review fix (2026-12-21, third round)", () => {
  it("sleep rejects NaN and Infinity, which would put them into every later beat", () => {
    expect(runPass(compile("sleep 0.0/0"), fresh()).error?.message).toMatch(/sleep expects/);
    expect(runPass(compile("sleep 1.0/0"), fresh()).error?.message).toMatch(/sleep expects/);
  });
});

// Expected lists below are written by hand from Sonic Pi 4.6.0's source (server/ruby/core.rb and
// lib/sonicpi/lang/core.rb, cited per test). Its doc examples are cited where they show the same thing.
describe("ring, tick and look", () => {
  // core.rb:2022-2023 (ring(*args) -> RingVector.new(args)); core.rb:562 and 889-893 (index % size).
  it("ring indexes modulo its size, negative indices included", () => {
    expect(notes(play("play ring(60, 62, 64)[4]"))).toEqual([[0, 62]]);
    expect(notes(play("play ring(60, 62, 64)[-1]"))).toEqual([[0, 64]]);
  });

  // Ruby raises FloatDomainError for a NaN index; so do we, rather than silently playing nothing.
  it("indexing a ring with NaN is an error, as in Ruby", () => {
    expect(runPass(compile("play ring(60, 62)[0.0/0]"), fresh()).error?.message).toMatch(/index must be a finite number/);
  });

  // core.rb:246-249 (tick -> ring[idx]) and core.rb:1029 (Array#ring). The lang doc at lang/core.rb:1429
  // says a list returns nil at the end, but the code wraps; the test follows the code.
  it("tick on a list plays its elements in turn and wraps round", () => {
    const es = play("4.times do\n  play [60, 62, 64].tick\n  sleep 1\nend");
    expect(notes(es)).toEqual([[0, 60], [1, 62], [2, 64], [3, 60]]);
  });

  // core.rb:273-295 (ThreadLocalCounter.tick: the first value is step - 1 = 0, then 1, 2, ...);
  // lang/core.rb:1382 doc: "puts tick #=> 0 ... 3".
  it("bare tick counts 0, 1, 2 from the start", () => {
    expect(notes(play("play tick\nplay tick\nplay tick"))).toEqual([[0, 0], [0, 1], [0, 2]]);
  });

  // lang/core.rb:1382: "puts tick(:foo) #=> 0 # named ticks have their own counts".
  it("named ticks have their own counts", () => {
    expect(notes(play("play tick(:foo)\nplay tick(:foo)\nplay tick(:bar)"))).toEqual([[0, 0], [0, 1], [0, 0]]);
  });

  // core.rb:297-310 (look reads the stored value, 0 if unset, and does not advance it);
  // lang/core.rb:1318 doc: "puts look #=> 2 (default tick is now 2)".
  it("look reads the tick without advancing it", () => {
    expect(notes(play("play look\ntick\ntick\ntick\nplay look\nplay look"))).toEqual([[0, 0], [0, 2], [0, 2]]);
    expect(notes(play("play look(:foo)"))).toEqual([[0, 0]]);
  });

  // lang/core.rb:1388 doc, step: "tick ... puts tick #=> 2; tick(step: 2) #=> 4; tick(step: 2) #=> 6;
  // tick(step: 10) #=> 16; tick #=> 17".
  it("tick with step: moves by the step, as the doc example shows", () => {
    const es = play("tick\ntick\ntick\nplay tick(step: 2)\nplay tick(step: 2)\nplay tick(step: 10)\nplay tick");
    expect(notes(es)).toEqual([[0, 4], [0, 6], [0, 16], [0, 17]]);
  });

  // lang/core.rb tick opts doc: offset "to add to index returned". core.rb:273-295 adds it to the
  // returned index only, so the counter itself is not changed: the second tick is value 1 -> 62.
  it("tick offset shifts the index returned, not the counter", () => {
    expect(notes(play("play [60, 62, 64].tick(offset: 1)\nplay [60, 62, 64].tick"))).toEqual([[0, 62], [0, 62]]);
  });

  // core.rb:273 (the default key is shared by every tick without a key): bare tick takes 0, so the
  // ring's tick takes 1 -> 62.
  it("bare tick and a ring's tick share the default counter", () => {
    expect(notes(play("tick\nplay [60, 62, 64].tick"))).toEqual([[0, 62]]);
  });

  // lang/core.rb:1362-1374 doc: ticks are "live_loop local", so they carry from one pass to the next.
  it("ticks carry across passes, as in live_loop", () => {
    const program = compile("play tick");
    const rs = runPasses(program, fresh(), 3);
    expect(rs.map((r) => notes(r.events))).toEqual([[[0, 0]], [[0, 1]], [[0, 2]]]);
  });

  // The same rule as the draw counter: playing from pass 3 must give the notes of playing through to it.
  it("locating to pass 3 gives the same ticks as playing through", () => {
    const program = compile("play [60, 62, 64].tick\nplay tick(:x)\nplay look\nsleep 1");
    const through = runPasses(program, fresh(), 4)[3];
    expect(through.error).toBeNull();          // an error would silence the pass and make this vacuous
    expect(through.events.length).toBeGreaterThan(0);
    expect(passAt(program, fresh(), 3).events).toEqual(through.events);
  });

  // Only ring, tick and look build a ring from a list or range; other methods must keep their own
  // errors, and a huge range must not be built for them.
  it("methods other than ring, tick and look do not build the list first", () => {
    const t = Date.now();
    expect(runPass(compile("(1.5..3).nosuch"), fresh()).error?.message).toMatch(/undefined method 'nosuch'/);
    expect(runPass(compile("(1..1_000_000_000).sum"), fresh()).error?.message).toMatch(/undefined method 'sum'/);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  // A non-finite step or offset must be refused, not reach the ring as NaN (which indexes nothing).
  it("tick refuses a NaN step", () => {
    expect(runPass(compile("play [60, 62].tick(step: 0.0/0)"), fresh()).error?.message).toMatch(/tick step and offset must be finite/);
  });

  it("look on a ring shows the element at the current tick", () => {
    expect(notes(play("tick\ntick\nplay [60, 62, 64].look"))).toEqual([[0, 62]]);
  });
});

describe("pass length", () => {
  it("warns when a pass does not fill the region", () => {
    expect(passLengthWarning(4, 4)).toBeNull();
    expect(passLengthWarning(3, 4)).toMatch(/3 beats but the region is 4 beats/);
  });
});

describe("pass limits and overruns (M1.1)", () => {
  it("40 sleeps of 0.1 fill a 4-beat pass without an overrun (float sums are tolerated)", () => {
    const r = runPass(compile("40.times do\n  sleep 0.1\nend"), fresh(), 4);
    expect(r.error).toBeNull();
  });

  it("an overrun reports both lengths, plays the events that fit and drops the ones past the end", () => {
    const r = runPass(compile("play 60\nsleep 3\nplay 62\nsleep 2\nplay 64"), fresh(), 4);
    expect(r.error?.message).toBe("code lasts 5 beats, pass is 4 beats");
    expect(notes(r.events)).toEqual([[0, 60], [3, 62]]);
  });

  it("an overrun is evaluated to the end: the full length is reported and the draws stay in order", () => {
    const code = "sleep 3\nx = rrand_i(0, 1000)\nsleep 4\nx = rrand_i(0, 1000)\nsleep 2";
    const a = fresh(5);
    const r = runPass(compile(code), a, 4);
    expect(r.error?.message).toBe("code lasts 9 beats, pass is 4 beats");
    const b = fresh(5);
    runPass(compile(code), b);   // no pass length: the same draws, with no error
    expect(notes(runPass(compile("play rrand_i(0, 1000)"), a, 4).events))
      .toEqual(notes(runPass(compile("play rrand_i(0, 1000)"), b).events));
  });

  it("a note at the exact pass end is carried into the next pass and plays once", () => {
    const state = fresh();
    const p0 = runPass(compile("play 60\nsleep 4\nplay 62"), state, 4);
    expect(p0.error).toBeNull();
    expect(notes(p0.events)).toEqual([[0, 60]]);
    const p1 = runPass(compile("play 64\nsleep 4"), state, 4);
    expect(notes(p1.events)).toEqual([[0, 62], [0, 64]]);
    const p2 = runPass(compile("sleep 4"), state, 4);
    expect(notes(p2.events)).toEqual([]);
  });

  it("the default pass length (none given) never overruns", () => {
    expect(runPass(compile("sleep 100"), fresh()).error).toBeNull();
  });
});

describe("evaluation caps (M1.1)", () => {
  it("stops a pass that runs too many steps, quickly", () => {
    const start = Date.now();
    const r = runPass(compile("100000.times do\n  x = 1 + 1 + 1\nend"), fresh());
    expect(r.error?.message).toMatch(/too many steps/);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("stops a pass that plays too many notes", () => {
    const r = runPass(compile("5000.times do\n  play 60\nend"), fresh());
    expect(r.error?.message).toMatch(/too many notes/);
    expect(r.events).toEqual([]);
  });

  it("1000000.times without sleep is stopped, not run", () => {
    const r = runPass(compile("1000000.times do\n  play 60\nend"), fresh());
    expect(r.error).not.toBeNull();
  });
});

describe("state after a failed pass (M1.1)", () => {
  it("keeps the draws made before the error", () => {
    const a = fresh(3);
    runPass(compile("rrand(0, 1)\nx = 1 / 0"), a);
    const b = fresh(3);
    b.rand.rand();
    expect(notes(runPass(compile("play rrand_i(0, 1000)"), a).events))
      .toEqual(notes(runPass(compile("play rrand_i(0, 1000)"), b).events));
  });

  it("keeps the ticks counted before the error", () => {
    const a = fresh();
    runPass(compile("tick\ntick\nx = 1 / 0"), a);
    expect(notes(runPass(compile("play tick"), a).events)).toEqual([[0, 2]]);
  });
});

describe("use_synth carries across passes (sound.rb:4027-4032, live_loop in core.rb:2260)", () => {
  it("a synth chosen in one pass is the default in the next", () => {
    const state = fresh();
    runPass(compile("use_synth :prophet\nplay 60"), state);
    const r = runPass(compile("play 62"), state);
    expect(r.events[0]).toMatchObject({ kind: "note", synth: "prophet" });
  });
});

describe("pass length through the multi-pass helpers (review finding, M1.1)", () => {
  it("passAt reports an overrun when the pass length is given", () => {
    const r = passAt(compile("sleep 5"), fresh(), 2, 4);
    expect(r.error?.message).toBe("code lasts 5 beats, pass is 4 beats");
  });

  it("runPasses carries a note at the pass end into the next pass, once", () => {
    const state = fresh();
    const [p0, p1] = runPasses(compile("play 60\nsleep 4\nplay 62"), state, 2, 4);
    expect(notes(p0.events)).toEqual([[0, 60]]);
    expect(notes(p1.events)).toEqual([[0, 62], [0, 60]]);
  });
});

describe("carried notes and the per-pass cap (review, M1.1)", () => {
  it("notes carried in from the previous pass do not count against this pass's cap", () => {
    const state = fresh();
    expect(runPass(compile("sleep 4\n3999.times do\n  play 60\nend"), state, 4).error).toBeNull();
    const r = runPass(compile("play 60\nplay 61"), state, 4);
    expect(r.error).toBeNull();
    expect(r.events).toHaveLength(4001);
  });
});

describe("review nits (M1.1)", () => {
  it("an overrun is reported at the sleep that crossed the pass end", () => {
    const r = passAt(compile("play 60\n\nsleep 2\nsleep 3"), fresh(), 0, 4);
    expect(r.error).toMatchObject({ line: 4, col: 1 });
  });

  it("a note carried from a good pass still plays when the next pass has a runtime error", () => {
    const state = fresh();
    runPass(compile("play 60\nsleep 4\nplay 62"), state, 4);
    const bad = runPass(compile("play 64\nx = 1 / 0"), state, 4);
    expect(bad.error).not.toBeNull();
    expect(notes(bad.events)).toEqual([[0, 62]]);   // the failing pass's own note (64) is silent
    expect(notes(runPass(compile("sleep 4"), state, 4).events)).toEqual([]);
  });
});
