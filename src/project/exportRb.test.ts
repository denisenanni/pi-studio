import { describe, expect, it } from "vitest";
import { checkCodeForRb, exportRb } from "./exportRb";
import { STREAM_LENGTH } from "../code/random";
import type { TableState } from "../code/randomTable";
import { makeDemoProject } from "./demo";
import { stretchBeats, stretchEnabled, stretchRate } from "./stretch";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";
import { parseProject, serializeProject } from "./projectFile";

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

describe("exportRb: a fractional pitch keeps its digits", () => {
  it("a computed time is written in 12 significant digits, not with float drift", () => {
    // 12 steps in a 4/4 bar: the note at step 1 starts at a third of a beat (sleep 1/3).
    const pattern = { ...notePattern(1, [note(1, 60)]), steps: 12 };
    const rb = exportRb(project([synthTrack("t")], [region("r", "t", 0, 1, pattern)]));
    expect(rb).toMatch(/sleep 0\.333333333333$/m);
    expect(rb).not.toMatch(/0\.33333333333333\d/);
  });

  it("writes 53.123456789 as it is, and it survives save and reopen", () => {
    const song = project([synthTrack("t")], [region("r", "t", 0, 1, notePattern(1, [note(0, 53.123456789)]))]);
    const reopened = parseProject(serializeProject(song));
    expect(exportRb(reopened)).toMatch(/play 53\.123456789,/);
  });
});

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

describe("sample hits in the export: the shared options", () => {
  it("a reversed track writes a negative rate, and a default rate is not written", () => {
    const rev = sampleTrack("k", "bd_haus", { params: { rate: -0.5 }, stretch: false });
    const plain = sampleTrack("p", "bd_haus", { params: { rate: 1 }, stretch: false });
    const rb = exportRb(project([rev, plain], [
      region("r", "k", 0, 1, hitPattern(1, [0])),
      region("q", "p", 0, 1, hitPattern(1, [0])),
    ]), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, rate: -0\.5$/m);
    // The plain track's hit is in the export, and it has no rate option.
    expect(rb.match(/^\s*sample :bd_haus\b.*$/gm)).toHaveLength(2);
    expect(rb).toMatch(/^\s*sample :bd_haus$/m);
  });

  it("a hit's pitch offset is written as the sum with the track's: none for 0, +3, -12", () => {
    const t = sampleTrack("k", "bd_haus", { params: { rpitch: 2 }, stretch: false });
    const p = hitPattern(1, [0, 4, 8]);
    p.stepParams[4] = { rpitch: 1 };
    p.stepParams[8] = { rpitch: -14 };
    p.stepParams[0] = { rpitch: 0 };
    const rb = exportRb(project([t], [region("r", "k", 0, 1, p)]), READY);
    const lines = (rb.match(/^\s*sample :bd_haus.*$/gm) ?? []).map((l) => l.trim());
    expect(lines).toEqual(["sample :bd_haus, rpitch: 2", "sample :bd_haus, rpitch: 3", "sample :bd_haus, rpitch: -12"]);
  });

  it("a filter is written as its MIDI note; off is not written, and -1 never is", () => {
    const f = sampleTrack("f", "bd_haus", { params: { lpf: 90, hpf: -1 }, stretch: false });
    const rb = exportRb(project([f], [region("r", "f", 0, 1, hitPattern(1, [0]))]), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, lpf: 90$/m);
    expect(rb).not.toMatch(/hpf|-1/);
  });

  it("envelope seconds follow the song's tempo: at 90 bpm one beat is 60/90 s", () => {
    const k = sampleTrack("k", "bd_haus", { params: { attack: 1, release: 0.5 }, stretch: false });
    const rb = exportRb(project([k], [region("r", "k", 0, 1, hitPattern(1, [0]))], { bpm: 90 }), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, attack: 0\.6667, release: 0\.3333$/m);
  });

  it("a random sustain range keeps its auto bound -1 (the scale is not applied to it)", () => {
    const k = sampleTrack("k", "bd_haus", { rrandParams: { sustain: [-1, 2] }, stretch: false });
    const rb = exportRb(project([k], [region("r", "k", 0, 1, hitPattern(1, [0]))]), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, sustain: rrand\(-1, 1\)$/m);
  });

  it("a random range on an envelope key is in seconds too", () => {
    const k = sampleTrack("k", "bd_haus", { rrandParams: { attack: [1, 2] }, stretch: false });
    const rb = exportRb(project([k], [region("r", "k", 0, 1, hitPattern(1, [0]))]), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, attack: rrand\(0\.5, 1\)$/m);
  });

  it("sample envelope times are written in seconds (Sonic Pi does not scale them); sustain auto is not written", () => {
    const k = sampleTrack("k", "bd_haus", { params: { attack: 1, decay: 2, sustain: 0.5, release: 0.25 }, stretch: false });
    const auto = sampleTrack("a", "bd_haus", { params: { sustain: -1 }, stretch: false });
    const rb = exportRb(project([k, auto], [
      region("r", "k", 0, 1, hitPattern(1, [0])),
      region("q", "a", 0, 1, hitPattern(1, [0])),
    ]), READY);
    // At 120 bpm one beat is 0.5 s: attack 1 beat = 0.5, decay 2 = 1, sustain 0.5 = 0.25, release 0.25 = 0.125.
    expect(rb).toMatch(/^\s*sample :bd_haus, attack: 0\.5, decay: 1, sustain: 0\.25, release: 0\.125$/m);
    expect(rb).not.toMatch(/sustain: -1/);
  });

  it("a reversed track with a random rate writes the minus sign in front of the draw", () => {
    const rev = sampleTrack("k", "bd_haus", { params: { rate: -0.5 }, rrandParams: { rate: [0.8, 1.2] }, stretch: false });
    const rb = exportRb(project([rev], [region("r", "k", 0, 1, hitPattern(1, [0]))]), READY);
    expect(rb).toMatch(/^\s*sample :bd_haus, rate: -rrand\(0\.8, 1\.2\)$/m);
  });
  it("only the options that differ from Sonic Pi's defaults are written; rpitch is the track's plus the hit's", () => {
    const k = sampleTrack("k", "bd_haus", { params: { rate: 1, lpf: -1, release: 0.5, rpitch: 2 }, stretch: false });
    const p = hitPattern(1, [0]);
    p.stepParams[0] = { rpitch: -5 };
    const rb = exportRb(project([k], [region("r", "k", 0, 1, p)]), READY);
    // release 0.5 beat is 0.25 s at 120 bpm.
    expect(rb).toMatch(/^\s*sample :bd_haus, release: 0\.25, rpitch: -3$/m);
    expect(rb).not.toMatch(/lpf|rate: 1|attack/);
  });
});

// ── Code regions (task 9) ───────────────────────────────────────────────────

const TABLE = (() => {
  const t = new Float64Array(STREAM_LENGTH);
  for (let i = 0; i < STREAM_LENGTH; i++) t[i] = ((i * 2654435761) % 1000003) / 1000003;
  return t;
})();
const READY: TableState = { status: "ready", table: TABLE };
const codeOf = (source: string, seed = 42) => ({ source, valid: source, seed });
const codeProject = (source: string, over: { muted?: boolean } = {}) => project(
  [synthTrack("lead", { synth: "prophet", mute: over.muted ?? false })],
  [region("c", "lead", 0, 1, notePattern(1, []), { name: "Lead", code: codeOf(source) })],
);

describe("exportRb: a code region is its code, in its track's thread", () => {
  it("the thread holds the synth, the code's seed, the code, and the pad to the end of the pass", () => {
    const rb = exportRb(codeProject("play 60\nsleep 1"));
    const lines = rb.split("\n").map((l) => l.trim());
    const at = lines.indexOf("in_thread do # Lead · bar 1");
    expect(at).toBeGreaterThan(-1);
    expect(lines.slice(at, at + 7)).toEqual([
      "in_thread do # Lead · bar 1", "use_synth :prophet", "use_random_seed 42", "play 60", "sleep 1", "sleep 3", "end",
    ]);
  });

  it("a region that cannot be written is left out with its reason, as a comment", () => {
    const rb = exportRb(codeProject("sample :bd_haus\nsleep 4"), READY);
    expect(rb).toMatch(/# NOT EXPORTED: Lead · bar 1: pass 1:/);
    expect(rb).not.toMatch(/use_random_seed/);
  });

  it("the random table's state reaches the code: code that draws is left out while the table loads", () => {
    const rb = exportRb(codeProject("play rrand_i(60, 72)"), { status: "loading" });
    expect(rb).toMatch(/# NOT EXPORTED: Lead · bar 1: .*not loaded yet/);
    expect(exportRb(codeProject("play rrand_i(60, 72)"), READY)).toMatch(/use_random_seed 42/);
  });
});

describe("checkCodeForRb: what the export flow asks about", () => {
  it("names each refusal with its region, and collects the warnings", () => {
    const p = codeProject("play rrand_i(60, 72)");
    const c = checkCodeForRb(p, { status: "idle" });
    expect(c.refusals).toEqual([expect.stringMatching(/^Lead \(bar 1\): the random table is not loaded yet/)]);
    expect(c.warnings).toEqual([]);
  });

  it("a muted track's code region is not written, so it is not checked", () => {
    const c = checkCodeForRb(codeProject("play rrand_i(60, 72)", { muted: true }), { status: "idle" });
    expect(c).toEqual({ refusals: [], warnings: [] });
  });

  it("a note held past the region end is a warning, not a refusal", () => {
    const c = checkCodeForRb(codeProject("sleep 2\nplay 60, sustain: 3\nsleep 2"), READY);
    expect(c.refusals).toEqual([]);
    expect(c.warnings).toHaveLength(1);
  });
});
