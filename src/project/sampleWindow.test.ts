import { describe, expect, it } from "vitest";
import { playsBackwards, windowState } from "./sampleWindow";
import { hitPattern, project, region, sampleTrack } from "../test/builders";
import type { Pattern, Project, Track } from "./types";

// loop_amen: stereo, 44.1 kHz, 77321 frames (the bundled file's own length).
const LOOP = { frames: 77321, sample_rate: 44100, channels: 2 };
const DUR = LOOP.frames / LOOP.sample_rate;
const song = (bpm = 120): Project => project([], [], { bpm });

/** One sample track with one hit at step 0 of a one-bar pattern (plus any extra steps). */
function one(params: Record<string, number> = {}, over: Partial<Track> = {}, steps = [0], bars = 1): { t: Track; p: Pattern } {
  const p = hitPattern(bars, steps);
  return { t: sampleTrack("k", "loop_amen", { params, stretch: false, ...over }), p };
}

describe("windowState: the part every hit hears", () => {
  it("a plain track hears the whole file", () => {
    const { t, p } = one();
    const s = windowState(t, [p], song(), LOOP);
    expect(s.heard).toEqual({ from: 0, to: 1, reverse: false });
    expect(s.lock).toEqual({});
    expect(s.notes).toEqual([]);
    expect(s.reverse).toBe(false);
  });

  it("a window hears only Start to Finish", () => {
    const { t, p } = one({ start: 0.25, finish: 0.75 });
    expect(windowState(t, [p], song(), LOOP).heard).toEqual({ from: 0.25, to: 0.75, reverse: false });
  });

  it("reverse keeps the same part of the file and sets the direction", () => {
    const { t, p } = one({ start: 0.25, finish: 0.75, rate: -1 });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.reverse).toBe(true);
    expect(s.heard).toEqual({ from: 0.25, to: 0.75, reverse: true });
  });

  it("an explicit short sustain at 120 bpm ends the sound early: 0.25 beat is 0.125 s of the file", () => {
    const { t, p } = one({ sustain: 0.25, attack: 0, release: 0 });
    const share = 0.125 / DUR;
    const s = windowState(t, [p], song(120), LOOP);
    expect(s.heard!.from).toBe(0);
    expect(s.heard!.to).toBeCloseTo(share, 9);
  });

  it("the envelope is in beats: at 90 bpm the same beats last longer than at 120", () => {
    const params = { sustain: 1, attack: 0, release: 0 };
    const at120 = windowState(one(params).t, [one(params).p], song(120), LOOP).heard!.to;
    const at90 = windowState(one(params).t, [one(params).p], song(90), LOOP).heard!.to;
    expect(at120).toBeCloseTo(0.5 / DUR, 9);
    expect(at90).toBeCloseTo((60 / 90) / DUR, 9);
    expect(at90).toBeGreaterThan(at120);
  });

  it("an explicit sustain longer than the file hears the whole window, not past it", () => {
    const { t, p } = one({ sustain: 60, attack: 0, release: 0 });
    expect(windowState(t, [p], song(120), LOOP).heard).toEqual({ from: 0, to: 1, reverse: false });
  });

  it("the envelope's attack, decay and release count toward the audible length", () => {
    const { t, p } = one({ attack: 0.5, decay: 0.5, sustain: 0.5, release: 0.5 });
    // 2 beats at 120 bpm = 1 s.
    expect(windowState(t, [p], song(120), LOOP).heard!.to).toBeCloseTo(1 / DUR, 9);
  });

  it("a higher rpitch plays faster, so the same envelope covers more of the file", () => {
    const { t, p } = one({ sustain: 0.5, attack: 0, release: 0, rpitch: 12 });
    // rpitch +12 doubles the rate: the file plays in half the time; the 0.25 s envelope covers half of that.
    const play = DUR / 2;
    expect(windowState(t, [p], song(120), LOOP).heard!.to).toBeCloseTo(0.25 / play, 9);
  });

  it("with a stretch, the file fills the pattern, so an auto sustain hears all of it at any pattern length", () => {
    const { t, p } = one({}, { stretch: true });
    const s = windowState(t, [p], song(120), LOOP);
    expect(s.heard).toEqual({ from: 0, to: 1, reverse: false });
  });

  it("two patterns of different lengths with an explicit sustain: the parts differ, so only the window is dimmed", () => {
    const params = { sustain: 0.25, attack: 0, release: 0 };
    const a = one(params, { stretch: true }, [0], 1).p;
    const b = one(params, { stretch: true }, [0], 2).p;
    const s = windowState(one(params, { stretch: true }).t, [a, b], song(120), LOOP);
    expect(s.heard).toBeNull();
    expect(s.notes.join(" ")).toMatch(/different parts/);
  });

  it("two patterns of different lengths with an auto sustain hear the same whole file", () => {
    const { t } = one({}, { stretch: true });
    const s = windowState(t, [one({}, { stretch: true }, [0], 1).p, one({}, { stretch: true }, [0], 2).p], song(120), LOOP);
    expect(s.heard).toEqual({ from: 0, to: 1, reverse: false });
  });

  it("a random rate has no one known value: no part, and a note says why", () => {
    const { t, p } = one({ start: 0.25, finish: 0.75 }, { rrandParams: { rate: [0.5, 2] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.heard).toBeNull();
    expect(s.notes.join(" ")).toMatch(/play length varies/);
  });

  it("a random envelope value has no one known value", () => {
    const { t, p } = one({}, { rrandParams: { sustain: [0.1, 0.5] } });
    expect(windowState(t, [p], song(), LOOP).heard).toBeNull();
  });

  it("hits that play in different directions: no one direction is shown (the track's rate is not the answer)", () => {
    const p = hitPattern(1, [0, 8]);
    p.stepParams[8] = { rate: -1 };
    const s = windowState(sampleTrack("k", "loop_amen", { params: { start: 0.25, finish: 0.75 }, stretch: false }), [p], song(), LOOP);
    expect(s.reverse).toBeNull();
    expect(s.heard).toBeNull();
    expect(s.notes.join(" ")).toMatch(/different parts/);
  });

  it("a random rate: the direction is not one known value either", () => {
    const { t, p } = one({}, { rrandParams: { rate: [0.5, 2] } });
    expect(windowState(t, [p], song(), LOOP).reverse).toBeNull();
  });

  it("an empty sample (no frames) plays nothing and gives no NaN bounds", () => {
    const { t, p } = one();
    const s = windowState(t, [p], song(), { frames: 0, sample_rate: 44100, channels: 2 });
    expect(s.heard).toBeNull();
    expect(s.notes.join(" ")).toMatch(/plays nothing/);
  });

  it("with no hits, nothing is heard and there is no note", () => {
    const { t } = one();
    const s = windowState(t, [hitPattern(1, [])], song(), LOOP);
    expect(s.heard).toBeNull();
    expect(s.notes).toEqual([]);
  });
});

describe("windowState: locks and notes", () => {
  it("a random range on Start locks only Start", () => {
    const { t, p } = one({}, { rrandParams: { start: [0, 0.5] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.lock.start).toBe("random 0–50%");
    expect(s.lock.finish).toBeUndefined();
  });

  it("a random range on Finish in one hit locks Finish", () => {
    const p = hitPattern(1, [0, 4]);
    p.stepRrandParams[4] = { finish: [0.5, 1] };
    const s = windowState(sampleTrack("k", "loop_amen", { stretch: false }), [p], song(), LOOP);
    expect(s.lock.finish).toBe("random on some hits only");
    expect(s.lock.start).toBeUndefined();
  });

  it("a loaded window with Start after Finish locks both handles, and plays the window backwards from Start", () => {
    const { t, p } = one({ start: 0.75, finish: 0.25 });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.lock.start).toMatch(/fix it in the boxes/);
    expect(s.lock.finish).toMatch(/fix it in the boxes/);
    // Checked against the render: the engine runs the line back, so the window plays from 0.75 down to 0.25.
    expect(s.heard).toEqual({ from: 0.25, to: 0.75, reverse: true });
    expect(s.reverse).toBe(true);
  });

  it("the direction rule: a negative rate and Start after Finish each reverse, and both together cancel", () => {
    expect(playsBackwards(1, 0, 1)).toBe(false);
    expect(playsBackwards(-1, 0, 1)).toBe(true);
    expect(playsBackwards(1, 0.8, 0.2)).toBe(true);
    expect(playsBackwards(-1, 0.8, 0.2)).toBe(false);
  });

  it("a Start equal to Finish is also locked", () => {
    const { t, p } = one({ start: 0.5, finish: 0.5 });
    expect(windowState(t, [p], song(), LOOP).lock.start).toBeDefined();
  });

  it("a hit that sets its own Start says so, and locks nothing", () => {
    const p = hitPattern(1, [0]);
    p.stepParams[0] = { start: 0.5 };
    const s = windowState(sampleTrack("k", "loop_amen", { stretch: false }), [p], song(), LOOP);
    expect(s.notes.join(" ")).toMatch(/Some hits set their own Start or Finish/);
    expect(s.lock).toEqual({});
  });

  it("a hit whose own window is inverted plays it backwards, and the panel says that hits set their own", () => {
    const p = hitPattern(1, [0]);
    p.stepParams[0] = { start: 0.8, finish: 0.2 };
    const s = windowState(sampleTrack("k", "loop_amen", { stretch: false }), [p], song(), LOOP);
    expect(s.heard!.from).toBeCloseTo(0.2, 12);
    expect(s.heard!.to).toBeCloseTo(0.8, 12);
    expect(s.heard!.reverse).toBe(true);
    expect(s.notes.join(" ")).toMatch(/Some hits set their own/);
  });

  it("a hit whose Start equals its Finish plays nothing, and says so", () => {
    const p = hitPattern(1, [0]);
    p.stepParams[0] = { start: 0.5, finish: 0.5 };
    const s = windowState(sampleTrack("k", "loop_amen", { stretch: false }), [p], song(), LOOP);
    expect(s.notes.join(" ")).toMatch(/plays nothing/);
    expect(s.heard).toBeNull();
  });

  it("a track with no region shows its own window and direction", () => {
    const t = sampleTrack("k", "loop_amen", { params: { start: 0.2, finish: 0.6, rate: -2 }, stretch: false });
    const s = windowState(t, [], song(), LOOP);
    expect(s.start).toBeCloseTo(0.2, 12);
    expect(s.finish).toBeCloseTo(0.6, 12);
    expect(s.reverse).toBe(true);
  });

  it("regions in a song: a region with a stretch uses the song's bpm, not the region's", () => {
    const { t, p } = one({}, { stretch: true });
    const r = region("r", "k", 0, 1, p);
    expect(windowState(t, [r.pattern], song(120), LOOP).heard).toEqual({ from: 0, to: 1, reverse: false });
  });
});

describe("windowState: a random Start or Finish", () => {
  it("the lock names the real range", () => {
    const { t, p } = one({ finish: 0.75 }, { rrandParams: { start: [0.1, 0.4] } });
    expect(windowState(t, [p], song(), LOOP).lock.start).toBe("random 10–40%");
  });

  it("random Start 0–50%, Finish 75%: every hit plays 50–75%, some may play from 0", () => {
    const { t, p } = one({ finish: 0.75 }, { rrandParams: { start: [0, 0.5] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.band).toEqual({ possible: { from: 0, to: 0.75 }, sure: { from: 0.5, to: 0.75 } });
    expect(s.heard).toBeNull();
    expect(s.reverse).toBe(false);
  });

  it("random Finish 60–90%, Start 10%: sure is 10–60%, possible is 10–90%", () => {
    const { t, p } = one({ start: 0.1 }, { rrandParams: { finish: [0.6, 0.9] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.lock.finish).toBe("random 60–90%");
    expect(s.band).toEqual({ possible: { from: 0.1, to: 0.9 }, sure: { from: 0.1, to: 0.6 } });
  });

  it("a random Start that stays below a fixed Finish has a sure part; without overlap there is none", () => {
    const { t, p } = one({ finish: 0.9 }, { rrandParams: { start: [0.2, 0.3] } });
    expect(windowState(t, [p], song(), LOOP).band).toEqual({ possible: { from: 0.2, to: 0.9 }, sure: { from: 0.3, to: 0.9 } });
  });

  it("Start and Finish meeting in some draws: no part is drawn, and the note says why", () => {
    const { t, p } = one({ finish: 0.5 }, { rrandParams: { start: [0.1, 0.8] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.band).toEqual({ possible: null, sure: null });
    expect(s.notes.join(" ")).toMatch(/meet in some draws/);
  });

  it("a random Start with an explicit sustain: no part is drawn, because the play length varies", () => {
    const { t, p } = one({ finish: 0.75, sustain: 0.5 }, { rrandParams: { start: [0, 0.5] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.band).toEqual({ possible: null, sure: null });
    expect(s.notes.join(" ")).toMatch(/play length varies with the range/);
  });

  it("a random rate with a random Start: no part is drawn", () => {
    const { t, p } = one({ finish: 0.75 }, { rrandParams: { start: [0, 0.5], rate: [0.5, 2] } });
    expect(windowState(t, [p], song(), LOOP).band).toEqual({ possible: null, sure: null });
  });

  it("reversed track with a random Start: the band is drawn and it plays backwards", () => {
    const { t, p } = one({ finish: 0.75, rate: -1 }, { rrandParams: { start: [0, 0.5] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.reverse).toBe(true);
    expect(s.band).toEqual({ possible: { from: 0, to: 0.75 }, sure: { from: 0.5, to: 0.75 } });
  });

  it("hits that draw different ranges: the sure part is the one they all share", () => {
    const p = hitPattern(1, [0, 4]);
    p.stepRrandParams[4] = { start: [0.4, 0.5] };
    const { t } = one({ finish: 0.75 }, { rrandParams: { start: [0, 0.2] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.lock.start).toBe("random, different on each hit");
    // The hit at step 4 starts at 0.4 to 0.5, so every hit is past 0.5: the shared part is 0.5 to 0.75.
    expect(s.band).toEqual({ possible: { from: 0, to: 0.75 }, sure: { from: 0.5, to: 0.75 } });
  });

  it("a fixed window has no band", () => {
    const { t, p } = one({ start: 0.25, finish: 0.75 });
    expect(windowState(t, [p], song(), LOOP).band).toBeNull();
  });

  it("a range written high-to-low means the same range: the band and the lock use its low and high ends", () => {
    const { t, p } = one({ finish: 0.75 }, { rrandParams: { start: [0.5, 0.1] } });
    const s = windowState(t, [p], song(), LOOP);
    expect(s.lock.start).toBe("random 10–50%");
    expect(s.band).toEqual({ possible: { from: 0.1, to: 0.75 }, sure: { from: 0.5, to: 0.75 } });
  });

  it("two hits with the same range, one written reversed, are one range", () => {
    const p = hitPattern(1, [0, 4]);
    p.stepRrandParams[4] = { start: [0.4, 0.1] };
    const { t } = one({ finish: 0.75 }, { rrandParams: { start: [0.1, 0.4] } });
    expect(windowState(t, [p], song(), LOOP).lock.start).toBe("random 10–40%");
  });
});
