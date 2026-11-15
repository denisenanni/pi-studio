import { describe, expect, it } from "vitest";
import { exportRb } from "./exportRb";
import { makeDemoProject } from "./demo";
import { stretchBeats, stretchEnabled, stretchRate } from "./stretch";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";

/** Total beats each `in_thread` lasts: leading sleep + N × (sleeps inside `N.times do`). */
function threadBeats(rb: string): Record<string, number> {
  const out: Record<string, number> = {};
  const lines = rb.split("\n").map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^in_thread do # (.+)$/);
    if (!m) continue;
    let total = 0, times = 1, depth = 1;
    for (let j = i + 1; j < lines.length && depth > 0; j++) {
      const l = lines[j];
      const t = l.match(/^(\d+)\.times do$/);
      if (t) { times = Number(t[1]); depth++; continue; }
      if (l === "end") { depth--; if (depth === 1) times = 1; continue; }
      if (/ do( #.*)?$/.test(l)) { depth++; continue; }
      const s = l.match(/^sleep ([\d.]+)$/);
      if (s) total += Number(s[1]) * times;
    }
    out[m[1]] = total;
  }
  return out;
}

describe("exportRb (Sonic Pi code)", () => {
  const rb = exportRb(makeDemoProject());

  it("sets the tempo and a synth per synth track", () => {
    expect(rb).toMatch(/^use_bpm 120$/m);
    expect(rb).toMatch(/use_synth :tb303/);
    expect(rb).toMatch(/use_synth :prophet/);
  });
  it("each region's thread ends exactly at the region's end (in beats)", () => {
    const beats = threadBeats(rb);
    expect(beats["Kick · bars 1–8"]).toBe(32);
    expect(beats["Hats · bars 3–8"]).toBe(32);
    expect(beats["Bassline · bars 1–4"]).toBe(16);
    expect(beats["Bassline · bars 5–8"]).toBe(32);
  });
  it("wraps each track in its fader/pan and FX chain; bypassed FX are listed, not exported", () => {
    const p = project(
      [synthTrack("Lead", { name: "Lead", volumeDb: -6, pan: -0.5, fxChain: [{ id: "f1", fxKey: "reverb", params: { mix: 0.4 } }, { id: "f2", fxKey: "echo", params: {}, bypass: true }] })],
      [region("r", "Lead", 0, 1, notePattern(1, [note(0, 60)]))],
    );
    const out = exportRb(p);
    expect(out).toMatch(/with_fx :pan, pan: -0\.5, amp: 0\.5012 do # -6 dB/);
    expect(out).toMatch(/with_fx :reverb, mix: 0\.4 do/);
    expect(out).not.toMatch(/with_fx :echo/);
    expect(out).toMatch(/# bypassed FX \(not exported\): echo/);
  });
  it("leaves out muted and non-soloed tracks, and never exports the metronome", () => {
    const p = project(
      [synthTrack("A", { name: "A", solo: true }), synthTrack("B", { name: "B" }), sampleTrack("C", "bd_haus", { name: "C", mute: true })],
      [region("ra", "A", 0, 1, notePattern(1, [note(0, 60)])), region("rb", "B", 0, 1, notePattern(1, [note(0, 62)])), region("rc", "C", 0, 1, hitPattern(1, [0]))],
    );
    const out = exportRb(p);
    expect(out).toMatch(/in_thread do # ra /);
    expect(out).not.toMatch(/in_thread do # rb /);
    expect(out).not.toMatch(/in_thread do # rc /);
    expect(out).toMatch(/# Left out \(muted \/ not soloed\): B, C/);
    expect(out).not.toMatch(/elec_tick/);
  });
});

describe("loop stretching", () => {
  const p = project([], [], { bpm: 120 });
  it("is on by default for loop samples only, and can be overridden", () => {
    expect(stretchEnabled(sampleTrack("l", "loop_amen"))).toBe(true);
    expect(stretchEnabled(sampleTrack("k", "bd_haus"))).toBe(false);
    expect(stretchEnabled(sampleTrack("l", "loop_amen", { stretch: false }))).toBe(false);
    expect(stretchEnabled(synthTrack("s"))).toBe(false);
  });
  it("plays a sample at the rate that makes it last the pattern length", () => {
    const oneBar = hitPattern(1, [0]);
    expect(stretchRate(2, oneBar, p)).toBe(1); // 1 bar @120 in 4/4 = 2 s
    expect(stretchRate(1, oneBar, p)).toBe(0.5);
    expect(stretchRate(2, oneBar, { ...p, bpm: 60 })).toBe(0.5);
    expect(stretchBeats(hitPattern(2, []), p)).toBe(8);
  });
});
