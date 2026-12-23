// The code regions as Sonic Pi code (the `.rb` export). Each region is its code as typed, once per pass,
// with the thread's random seed and a `sleep` that pads each pass to its length. Refusals say why a region
// cannot be written; warnings say what Sonic Pi will do differently.
//
// The regions are expanded in the order and with the song budget playback uses (`codeRbForSong`), so a
// region that playback leaves silent for lack of notes is refused here, not written in full.

import { compile, newRunState, runPass } from "../code/interp";
import { SpRandom } from "../code/random";
import { defaultsOf, expandRegion, MAX_REGION_EVENTS, MAX_REGION_STEPS, MAX_SONG_EVENTS, MAX_SONG_STEPS } from "../code/expand";
import { parse } from "../code/parser";
import type { TableState } from "../code/randomTable";
import { isAudible } from "../engine/mixer";
import type { Project, Region, Track } from "./types";

const EPS = 1e-6;
/** Number → compact Ruby literal (max 4 decimals). */
const num = (v: number) => String(Number(v.toFixed(4)));
const indent = (lines: string[]) => lines.map((l) => (l ? `  ${l}` : l));

export type CodeRbResult = { lines: string[]; refusals: string[]; warnings: string[] };
/** What is left of the song's note and step budgets; each region spends from it, as playback does. */
export type CodeBudget = { events: number; steps: number };

const tableOf = (t: TableState) => (t.status === "ready" ? t.table : null);

/**
 * One code region: its thread lines (the seed, then each pass), or the reasons it cannot be written.
 * `budget` is spent by the region's expansion, as playback spends it (default: the region's own caps).
 */
export function codeRegionRb(r: Region, t: Track, project: Project, table: TableState,
  budget: CodeBudget = { events: MAX_REGION_EVENTS, steps: MAX_REGION_STEPS }): CodeRbResult {
  const code = r.code;
  if (!code) return { lines: [], refusals: [], warnings: [] };
  const bpb = project.timeSignature[0];
  const passBeats = r.pattern.bars * bpb;
  const regionBeats = r.lengthBars * bpb;
  const refusals: string[] = [];

  // The same expansion as playback (it uses the last valid code), spending the same budget.
  const exp = expandRegion({
    valid: code.valid, seed: code.seed, passBeats, regionBeats, offsetBeats: (code.offsetBars ?? 0) * bpb,
    synth: t.synth, table: tableOf(table), eventBudget: budget.events, stepBudget: budget.steps,
  });
  budget.events = Math.max(0, budget.events - exp.events.length);
  budget.steps = Math.max(0, budget.steps - exp.steps);

  let parseFailure: string | null = null;
  try {
    parse(code.source);
  } catch (err) {
    parseFailure = err instanceof Error ? err.message : String(err);
    refusals.push(`the code does not parse: ${parseFailure}`);
  }
  if (code.valid === null) refusals.push("the code has never been valid");
  if ((code.offsetBars ?? 0) > 0) refusals.push("it is the right half of a split: the export does not handle split regions yet");
  const passes = passBeats > 0 ? regionBeats / passBeats : 0;
  if (!(passBeats > 0) || Math.abs(passes - Math.round(passes)) > EPS || Math.round(passes) < 1) {
    refusals.push(`a pattern of ${r.pattern.bars} bar(s) does not fill the ${r.lengthBars}-bar region in whole passes`);
  }
  // The expansion's own refusals: a missing table, a runtime error, an overrun, an unsupported call, and the
  // song's budget running out (the same message playback shows).
  if (exp.status === "loading") {
    refusals.push(table.status === "error"
      ? `the random table did not load: ${table.message}`
      : "the random table is not loaded yet: open the code editor or press Play once, then export again");
  }
  // Saved code that no longer parses is already reported above.
  if (exp.error && exp.error !== parseFailure) refusals.push(exp.error);
  for (const p of exp.passErrors) refusals.push(`pass ${p.pass + 1}: ${p.message}`);
  if (refusals.length) return { lines: [], refusals, warnings: [] };

  // Each pass's length, and the notes whose envelope holds past the region end.
  const program = compile(code.valid!);
  const state = newRunState(new SpRandom(tableOf(table)!, code.seed));
  state.synth = t.synth;
  const beats: number[] = [];
  const crossingBars = new Set<number>();
  for (let k = 0; k < Math.round(passes); k++) {
    const res = runPass(program, state, passBeats);
    beats.push(res.beats);
    for (const e of res.events) {
      if (e.kind !== "note") continue;
      const at = k * passBeats + e.beat;
      if (at >= regionBeats - EPS) continue;
      const params: Record<string, number> = { ...(defaultsOf(e.synth) ?? {}) };
      for (const [key, v] of Object.entries(e.opts)) if (typeof v === "number") params[key] = v;
      const held = (params.attack ?? 0) + (params.decay ?? 0) + (params.sustain ?? 0);
      if (held > regionBeats - at + EPS) crossingBars.add(r.startBar + Math.floor(at / bpb) + 1);   // a song bar
    }
  }

  const pads = beats.map((b) => (Math.abs(passBeats - b) < EPS ? 0 : Math.max(0, passBeats - b)));
  const pad = (p: number) => (p > EPS ? [`sleep ${num(p)}`] : []);
  const body = code.valid!.split("\n").map((l) => l.replace(/\s+$/, ""));
  while (body.length && body[body.length - 1] === "") body.pop();

  const n = Math.round(passes);
  const lines = [`use_random_seed ${code.seed}`];
  if (n === 1) lines.push(...body, ...pad(pads[0]));
  else if (pads.every((p) => Math.abs(p - pads[0]) < EPS)) lines.push(`${n}.times do`, ...indent(body), ...indent(pad(pads[0])), "end");
  else pads.forEach((p, k) => lines.push(`# pass ${k + 1}`, ...body, ...pad(p)));

  const warnings: string[] = [];
  if (crossingBars.size) {
    const bars = [...crossingBars].sort((a, b) => a - b);
    warnings.push(`${r.name}: a note holds past the region end (attack + decay + sustain) from bar ${bars.join(", ")}. `
      + "Sonic Pi plays the whole envelope; PiStudio cuts the note at the region end.");
  }
  return { lines, refusals: [], warnings };
}

/**
 * Every code region that plays, expanded in playback's order with the song's budget: the region id → its
 * result. Muted and unsoloed tracks play nothing, so they spend no budget and are not in the result.
 */
export function codeRbForSong(project: Project, table: TableState, budget: CodeBudget = { events: MAX_SONG_EVENTS, steps: MAX_SONG_STEPS }): Map<string, CodeRbResult> {
  const out = new Map<string, CodeRbResult>();
  const anySolo = project.tracks.some((t) => t.solo);
  for (const t of project.tracks) {
    if (t.kind !== "synth" || !isAudible(t, anySolo)) continue;
    for (const r of project.regions.filter((x) => x.trackId === t.id)) {
      if (r.code) out.set(r.id, codeRegionRb(r, t, project, table, budget));
    }
  }
  return out;
}
