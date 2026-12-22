import { beforeEach, describe, expect, it } from "vitest";
import { STREAM_LENGTH } from "./random";
import { clearExpansionCache, expandRegion, MAX_REGION_EVENTS, MAX_REGION_STEPS, type ExpandInput } from "./expand";

// Synthetic table, not Sonic Pi's (the real one is never in the repo).
const TABLE = (() => {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
})();

const base = (over: Partial<ExpandInput>): ExpandInput => ({
  valid: null, seed: 0, passBeats: 4, regionBeats: 4, synth: "beep", table: TABLE, ...over,
});
const run = (over: Partial<ExpandInput>) => expandRegion(base(over));
const beats = (r: ReturnType<typeof run>) => r.events.map((e) => e.beat);

beforeEach(() => clearExpansionCache());

describe("expansion: events from pass 0", () => {
  it("gives the same events for the same code and seed (computed fresh each time)", () => {
    const input = { valid: "play rrand_i(40, 80)\nsleep 1\nplay rrand_i(40, 80)\nsleep 3", seed: 7, regionBeats: 8 };
    const a = run(input);
    clearExpansionCache();
    expect(run(input)).toEqual(a);
    expect(a.status).toBe("ok");
  });

  it("consecutive passes differ: the draw counter runs across passes", () => {
    const r = run({ valid: "play rrand_i(40, 80)\nsleep 4", regionBeats: 8 });
    expect(r.events.map((e) => e.note)).toHaveLength(2);
    expect(r.events[0].note).not.toBe(r.events[1].note);
  });

  it("a different seed gives different notes", () => {
    const code = "play rrand_i(40, 80)\nsleep 4";
    expect(run({ valid: code, seed: 1, regionBeats: 4 }).events[0].note)
      .not.toBe(run({ valid: code, seed: 2, regionBeats: 4 }).events[0].note);
  });

  it("fills each event with the synth's catalogue defaults, and the code's own options win", () => {
    const r = run({ valid: "play 60, release: 3" });
    expect(r.events[0]).toMatchObject({ synth: "beep", note: 60 });
    expect(r.events[0].params.release).toBe(3);   // from the code
    expect(r.events[0].params.attack).toBe(0);    // from the catalogue (beep)
    expect(r.events[0].params).not.toHaveProperty("note");
  });
});

describe("expansion: note lengths and the region end", () => {
  it("a long release is not cut at the pass end: it overlaps the next pass", () => {
    const r = run({ valid: "sleep 3\nplay 60, release: 3\nsleep 1", passBeats: 4, regionBeats: 8 });
    const first = r.events[0];
    expect(first.beat).toBe(3);
    expect(first.beat + (first.params.release ?? 0)).toBeGreaterThan(4);   // rings into pass 1
    expect(r.events.map((e) => e.beat)).toEqual([3, 7]);
  });

  it("the region end cuts a note's sustain, as the piano roll does", () => {
    const r = run({ valid: "sleep 1\nplay 60, sustain: 3", passBeats: 2, regionBeats: 2 });
    expect(r.events).toHaveLength(1);
    expect(r.events[0].params.sustain).toBe(1);   // 2 - 1: stops at the region end
  });

  it("notes that start past the region end are dropped; a pass's end-note plays once, in the next pass", () => {
    const r = run({ valid: "play 60\nsleep 2\nplay 62", passBeats: 2, regionBeats: 3 });
    expect(r.status).toBe("ok");
    expect(r.events.map((e) => [e.beat, e.note])).toEqual([[0, 60], [2, 62], [2, 60]]);
  });

  it("a region that ends partway through a pass drops the notes of that pass past its end", () => {
    const r = run({ valid: "play 60\nsleep 0.5\nplay 62", passBeats: 2, regionBeats: 2.5 });
    expect(beats(r)).toEqual([0, 0.5, 2]);   // pass 1 starts at 2: its 62 at 2.5 is past the region end
  });
});

describe("expansion: the random table and silence", () => {
  it("while the table is missing, a pass that draws is silent with status loading; one that does not draw plays", () => {
    const draws = run({ valid: "play rrand_i(1, 2)\nsleep 4", table: null });
    expect(draws.status).toBe("loading");
    expect(draws.events).toEqual([]);
    const plain = run({ valid: "play 60\nsleep 4", table: null });
    expect(plain.status).toBe("ok");
    expect(beats(plain)).toEqual([0]);
  });

  it("when the table arrives, the same region plays from pass 0", () => {
    const code = { valid: "play rrand_i(40, 80)\nsleep 4", regionBeats: 8 };
    expect(run({ ...code, table: null }).status).toBe("loading");
    const ready = run(code);
    expect(ready.status).toBe("ok");
    expect(ready.events).toHaveLength(2);
  });

  it("a region that was never valid is silent, with status silent", () => {
    const r = run({ valid: null });
    expect(r.status).toBe("silent");
    expect(r.events).toEqual([]);
  });
});

describe("expansion: errors are per pass and visible", () => {
  it("sample and with_fx are not played yet: the pass says so and is silent", () => {
    const r = run({ valid: "sample :bd_haus" });
    expect(r.events).toEqual([]);
    expect(r.passErrors[0].message).toMatch(/not played yet/);
  });

  it("an unknown synth is an error", () => {
    const r = run({ valid: "use_synth :nosuch\nplay 60" });
    expect(r.passErrors[0].message).toMatch(/unknown synth :nosuch/);
  });

  it("a runtime error silences its pass only; the other passes play", () => {
    // The tick is 0 in pass 0 and 1 in pass 1: only pass 1 fails.
    const r = run({ valid: "play 60\nsleep 1\nif tick == 1\n  x = 1 / 0\nend", passBeats: 2, regionBeats: 4 });
    expect(r.passErrors.map((e) => e.pass)).toEqual([1]);
    expect(beats(r)).toEqual([0]);   // pass 0 plays; pass 1's own notes are silent
  });
});

describe("expansion: notes that survive a pass's error (review of M1.4)", () => {
  it("a note carried from a good pass still plays when the next pass has a runtime error", () => {
    // Pass 0 ends on its 62 (carried into pass 1); pass 1 fails at run time, and its own notes are silent.
    const r = run({ valid: "play 60\nsleep 2\nplay 62\nif tick == 1\n  x = 1 / 0\nend", passBeats: 2, regionBeats: 4 });
    expect(r.passErrors.map((e) => e.pass)).toEqual([1]);
    expect(beats(r)).toEqual([0, 2]);   // 60 at 0; the carried 62 at 2
  });

  it("an overrun keeps the events that fit in its pass and reports the error", () => {
    const r = run({ valid: "play 60\nsleep 1\nplay 62\nsleep 5", passBeats: 2, regionBeats: 2 });
    expect(r.passErrors[0].message).toMatch(/code lasts 6 beats, pass is 2 beats/);
    expect(beats(r)).toEqual([0, 1]);
  });

  it("a note carried into a pass that waits for the table still plays; the waiting pass is silent", () => {
    const r = run({ valid: "play 60\nsleep 2\nplay 62\nif tick == 1\n  play rrand_i(1, 2)\nend", passBeats: 2, regionBeats: 4, table: null });
    expect(r.status).toBe("loading");
    expect(beats(r)).toEqual([0, 2]);
  });
});

describe("expansion: caps", () => {
  it("a region over the total event cap is silent with an error", () => {
    const r = run({ valid: "3900.times do\n  play 60\n  sleep 0.001\nend", passBeats: 4, regionBeats: 24 });
    expect(r.events).toEqual([]);
    expect(r.error).toMatch(new RegExp(`too many notes \\(limit ${MAX_REGION_EVENTS}\\)`));
  });

  it("a region over the step budget stops: the later passes are silent, with an error", () => {
    const r = run({ valid: "99000.times do\n  nil\nend", passBeats: 1, regionBeats: 20 });
    expect(r.error).toMatch(new RegExp(`step budget \\(${MAX_REGION_STEPS} steps\\)`));
    expect(r.steps).toBeLessThanOrEqual(MAX_REGION_STEPS + 200_000);
  });
});

describe("expansion: review of M1.4 round 2", () => {
  it("a with_fx note carried over a pass end silences only itself; the next pass's own notes play", () => {
    // Pass 0 ends on the with_fx 60 (beat 4): it spills into pass 1 with its fx; pass 1's own 62 plays.
    const r = run({ valid: "play 62\nsleep 4\nwith_fx :echo do\n  play 60\nend", passBeats: 4, regionBeats: 8 });
    expect(r.events.map((e) => e.note)).toEqual([62, 62]);
    expect(beats(r)).toEqual([0, 4]);
    expect(r.passErrors.some((e) => /with_fx is not played yet/.test(e.message))).toBe(true);
  });

  it("a pass length of zero is an error, not an endless expansion", () => {
    const r = run({ valid: "play 60", passBeats: 0, regionBeats: 4 });
    expect(r.events).toEqual([]);
    expect(r.error).toMatch(/pass length must be more than 0 beats/);
  });
});

describe("expansion: messages about the song's budget (review of M1.4 round 3)", () => {
  it("a region silent because the song's note budget is used up says so, not that its own limit is reached", () => {
    const r = run({ valid: "play 60\nsleep 0.1\nplay 61\nsleep 0.1\nplay 62", passBeats: 4, regionBeats: 4, eventBudget: 2 });
    expect(r.error).toMatch(/song's note limit is used up/);
    expect(r.events).toEqual([]);
  });
});

describe("expansion: a region with no step budget left (review of M1.4 round 4)", () => {
  it("plays no pass at all, and says why", () => {
    const r = run({ valid: "play 60", passBeats: 4, regionBeats: 4, stepBudget: 0 });
    expect(r.events).toEqual([]);
    expect(r.steps).toBe(0);
    expect(r.error).toMatch(/step budget \(0 steps\)/);
  });
});

describe("expansion: a split region (task 7)", () => {
  // 8 notes in a 4-beat pass: notes at 0, 0.5, … 3.5 of each pass.
  const code = "8.times do\n  play rrand_i(40, 80)\n  sleep 0.5\nend";
  const onsets = (r: ReturnType<typeof run>) => r.events.map((e) => [e.beat, e.note]);

  it("the two halves of a split make exactly the notes of the whole, cut in the middle of a pass", () => {
    const whole = run({ valid: code, passBeats: 4, regionBeats: 8 });
    const left = run({ valid: code, passBeats: 4, regionBeats: 3 });
    const right = run({ valid: code, passBeats: 4, regionBeats: 5, offsetBeats: 3 });
    const halves = [...onsets(left), ...right.events.map((e) => [e.beat + 3, e.note])];
    expect(halves).toEqual(onsets(whole));
    expect(right.events[0].beat).toBe(0);   // the note at beat 3, which is the cut, starts the right half
  });

  it("a note exactly at the cut belongs to the right half, once", () => {
    const loop = "4.times do\n  play 60\n  sleep 1\nend";
    const whole = run({ valid: loop, passBeats: 4, regionBeats: 4 });
    const right = run({ valid: loop, passBeats: 4, regionBeats: 2, offsetBeats: 1 });
    expect(beats(whole)).toEqual([0, 1, 2, 3]);
    expect(beats(right)).toEqual([0, 1]);   // the whole's notes at 1 and 2 (the cut is at 1), moved to start at 0
  });
});

describe("expansion: a split's right half reports only what it plays (review of task 7)", () => {
  it("an error in a pass before the cut is not the right half's notice", () => {
    // Pass 0 fails at run time; pass 1 is fine. The right half starts at beat 2 (pass 1).
    const code = "play 60\nsleep 1\nif tick == 0\n  x = 1 / 0\nend";
    const whole = run({ valid: code, passBeats: 2, regionBeats: 4 });
    const right = run({ valid: code, passBeats: 2, regionBeats: 2, offsetBeats: 2 });
    expect(whole.passErrors.map((e) => e.pass)).toEqual([0]);
    expect(right.passErrors).toEqual([]);
  });

  it("a half whose pre-cut passes use up the step budget says so, rather than going silent", () => {
    // Pass 0 and pass 1 come before the cut at beat 8; the budget runs out before the half's own pass.
    const code = "play 60\nsleep 4";
    const right = run({ valid: code, passBeats: 4, regionBeats: 4, offsetBeats: 8, stepBudget: 4 });
    expect(right.events).toEqual([]);
    expect(right.error).toMatch(/step budget \(4 steps\)/);
  });
});
