// Worst-case cost of expanding one code region, and of sending its snapshot (M1.4, TODO.md).
// Prints the numbers; asserts the budget that matters: the UI must not block for more than 100 ms.
import { describe, expect, it } from "vitest";
// The millisecond budgets depend on the machine, so they run only when asked: TIMING_BUDGET=1 npx vitest run src/code/expand.timing.test.ts.
// The numbers are printed on every run.
const budgeted = process.env.TIMING_BUDGET === "1" ? it : it.skip;
import { STREAM_LENGTH } from "./random";
import { clearExpansionCache, expandRegion, type ExpandInput } from "./expand";

const TABLE = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 2654435761) % 1000003) / 1000003);

/** Median of `runs` fresh expansions (cache cleared each time), in milliseconds. */
function timeExpansion(input: ExpandInput, runs = 5) {
  const times: number[] = [];
  let events = 0, error: string | null = null, steps = 0;
  for (let i = 0; i < runs; i++) {
    clearExpansionCache();
    const t0 = performance.now();
    const r = expandRegion(input);
    times.push(performance.now() - t0);
    events = r.events.length; error = r.error; steps = r.steps;
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(runs / 2)], events, error, steps };
}

const cases: { name: string; input: ExpandInput }[] = [
  { name: "typical: 8 notes a bar, 8 bars", input: { valid: "8.times do\n  play rrand_i(40, 80)\n  sleep 0.5\nend", seed: 1, passBeats: 4, regionBeats: 32, synth: "beep", table: TABLE } },
  { name: "worst valid: 8,000 notes (4,000 a pass, 2 passes)", input: { valid: "4000.times do\n  play rrand_i(40, 80)\n  sleep 0.001\nend", seed: 1, passBeats: 4, regionBeats: 8, synth: "beep", table: TABLE } },
  { name: "over the note cap: 3 passes of 3,900", input: { valid: "3900.times do\n  play 60\n  sleep 0.001\nend", seed: 1, passBeats: 4, regionBeats: 12, synth: "beep", table: TABLE } },
  { name: "over the step budget: 50,000 loop steps a pass, 20 passes", input: { valid: "50000.times do\n  nil\nend", seed: 1, passBeats: 1, regionBeats: 20, synth: "beep", table: TABLE } },
];

describe("expansion timing", () => {
  budgeted("measures each worst case and keeps the UI budget", () => {
    const rows = cases.map((c) => ({ name: c.name, ...timeExpansion(c.input) }));
    console.log("\n[expansion timing, median of 5 fresh runs]");
    for (const r of rows) {
      console.log(`  ${r.ms.toFixed(1).padStart(7)} ms  ${String(r.events).padStart(6)} notes  ${String(r.steps).padStart(9)} steps  ${r.name}${r.error ? `  [error: ${r.error}]` : ""}`);
    }
    for (const r of rows) expect(r.ms, r.name).toBeLessThan(100);
  });

  budgeted("measures the snapshot's size and the cost of building and sending it", () => {
    const input = cases[1].input;
    clearExpansionCache();
    const t0 = performance.now();
    const r = expandRegion(input);
    const payload = JSON.stringify({ tracks: [{ regions: [{ timed: r.events.map((e) => ({ offsetBars: e.beat / 4, synthdef: `sonic-pi-${e.synth}`, note: e.note, params: e.params })) }] }] });
    const ms = performance.now() - t0;
    // The song-wide cap (16,000 notes, shared by the regions): the worst song is two regions at 8,000 each.
    clearExpansionCache();
    const t1 = performance.now();
    const song = [0, 1].map((k) => expandRegion({ ...input, seed: k + 1 }));
    const songPayload = JSON.stringify(song.map((r) => r.events.map((e) => ({ offsetBars: e.beat / 4, synthdef: `sonic-pi-${e.synth}`, note: e.note, params: e.params }))));
    const songMs = performance.now() - t1;
    console.log(`\n[worst song: 2 regions, 16,000 notes] ${(songPayload.length / 1024 / 1024).toFixed(1)} MiB of JSON, expand + build + stringify ${songMs.toFixed(1)} ms`);
    expect(songMs).toBeLessThan(100);
    console.log(`\n[snapshot for the worst valid region] ${r.events.length} notes, ${(payload.length / 1024).toFixed(0)} KiB of JSON, build + stringify ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(100);
  });
});
