// Expands one code region into timed notes (M1.4 of Code regions, TODO.md). The region's passes
// run from pass 0 with its stored seed, so the same code and seed always give the same notes.
// The result is cached: an edit elsewhere in the song does not evaluate this region again.
//
// Rules (approved 2026-12-22):
// - Passes repeat to fill the region; the last one may be cut by the region end.
// - A note's sustain is cut at the region end; its release rings past it, as a piano-roll note does.
// - A pass whose draws need the random table that is still loading is silent, with status "loading".
// - `sample` and `with_fx` are not played yet: the pass says so and is silent.
// - Caps: a region has at most MAX_REGION_EVENTS notes and MAX_REGION_STEPS steps. Over either, the
//   region is silent and says why.

import { compile, newRunState, runPass, type Event } from "./interp";
import { CodeError } from "./parser";
import { SpRandom } from "./random";
import { CATALOG } from "../data/synthCatalog";

/** Most notes one region may produce. At 20,000 the worst valid snapshot blocked the UI for about 130 ms
 *  (57 ms to expand, 75 ms to build and stringify 7 MiB); 8,000 keeps it near 50 ms. See TODO.md (M1.4). */
export const MAX_REGION_EVENTS = 8_000;
/** Most evaluation steps one region may take over all its passes. */
export const MAX_REGION_STEPS = 1_000_000;

/** The whole song's budget for code regions (shared by playback and the .rb export): notes and steps. */
export const MAX_SONG_EVENTS = 16_000;
export const MAX_SONG_STEPS = 1_000_000;
const TOL = 1e-6;

/** A note placed on the region's timeline: `beat` counts from the region's start. */
export type TimedNote = { beat: number; synth: string; note: number; params: Record<string, number> };

export type ExpandStatus = "ok" | "loading" | "silent";

export type Expansion = {
  /** "silent": the code was never valid. "loading": some passes wait for the random table. */
  status: ExpandStatus;
  events: TimedNote[];
  /** Errors per pass (pass numbers count from 0); those passes are silent. */
  passErrors: { pass: number; message: string }[];
  /** Region-level error (a cap was hit); the region is then silent. */
  error: string | null;
  steps: number;
};

export type ExpandInput = {
  /** The last source that parsed (what plays); null when the code has never been valid. */
  valid: string | null;
  seed: number;
  /** One pass, in beats (the pattern length times the beats per bar). */
  passBeats: number;
  /** The region's length, in beats. */
  regionBeats: number;
  /** Where this region's code starts, in beats from the original region's start (a split's right half
   *  has it; 0 otherwise). The code runs from pass 0 as if the region had never been cut, and only the
   *  notes from this point on are kept, moved to start at 0. */
  offsetBeats?: number;
  /** The track's synth: the one a region starts on (`use_synth` changes it within the code). */
  synth: string;
  /** The random table, or null while it loads. */
  table: Float64Array | null;
  /** Most notes and steps this region may use: the song's remaining budget (default: the region caps). */
  eventBudget?: number;
  stepBudget?: number;
};

const cache = new Map<string, Expansion>();
const CACHE_LIMIT = 64;

/** Forget every cached expansion (tests use it to recompute from scratch). */
export function clearExpansionCache(): void {
  cache.clear();
}

export function expandRegion(input: ExpandInput): Expansion {
  const key = JSON.stringify([input.valid, input.seed, input.passBeats, input.regionBeats, input.offsetBeats ?? 0, input.synth, input.table !== null,
    input.eventBudget ?? MAX_REGION_EVENTS, input.stepBudget ?? MAX_REGION_STEPS]);
  const hit = cache.get(key);
  if (hit) return hit;
  const out = compute(input);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(key, out);
  return out;
}

/** The catalogue's default for every parameter of a synth (Sonic Pi's defaults for play). */
export function defaultsOf(synth: string): Record<string, number> | null {
  const s = CATALOG.find((c) => c.name === synth);
  if (!s) return null;
  return Object.fromEntries(s.params.map((p) => [p.key, p.default]));
}

function compute(i: ExpandInput): Expansion {
  const out: Expansion = { status: "ok", events: [], passErrors: [], error: null, steps: 0 };
  if (i.valid === null) return { ...out, status: "silent" };
  if (!(i.passBeats > 0)) return { ...out, status: "silent", error: "the pass length must be more than 0 beats" };
  const eventBudget = i.eventBudget ?? MAX_REGION_EVENTS;
  const stepBudget = i.stepBudget ?? MAX_REGION_STEPS;
  let program;
  try {
    program = compile(i.valid);
  } catch (e) {
    // Saved code that this version no longer accepts.
    if (e instanceof CodeError) return { ...out, status: "silent", error: e.message };
    throw e;
  }
  const state = newRunState(new SpRandom(i.table, i.seed));
  state.synth = i.synth;
  const cutAt = i.offsetBeats ?? 0;
  const whole = cutAt + i.regionBeats;   // the code's own timeline, from the original start
  const passes = Math.max(1, Math.ceil(whole / i.passBeats - TOL));

  for (let k = 0; k < passes; k++) {
    if (out.steps >= stepBudget) {   // >=: with no budget left, no pass runs
      out.error = `expansion stopped at the step budget (${stepBudget} steps); later passes are silent`;
      break;
    }
    const r = runPass(program, state, i.passBeats);
    out.steps += r.steps;
    // A pass that waits for the table is not an error; any other error silences only that pass's own
    // notes. The notes carried in from the pass before (and an overrun's notes that fit) still play.
    // A pass that ends before the cut still runs (its draws come first), but its errors and events are
    // not this region's: only the passes that reach the region's own time report and play.
    const touches = (k + 1) * i.passBeats > cutAt + TOL;
    if (r.needsTable) out.status = "loading";
    else if (r.error && touches) out.passErrors.push({ pass: k, message: r.error.message });
    const offset = k * i.passBeats;
    const reported = new Set<string>();
    for (const e of touches ? r.events : []) {
      const problem = eventProblem(e);
      if (problem) {
        // Only this event is dropped; the pass's other notes play. Each message is reported once per pass.
        if (!reported.has(problem)) {
          reported.add(problem);
          out.passErrors.push({ pass: k, message: problem });
        }
        continue;
      }
      if (e.kind !== "note") continue;
      const beat = offset + e.beat;
      if (beat < cutAt - TOL || beat >= whole - TOL) continue;   // before this region's start, or past its end
      out.events.push(placed(e, beat - cutAt, i.regionBeats));
      if (out.events.length > eventBudget) {
        out.error = eventBudget < MAX_REGION_EVENTS
          ? `the song's note limit is used up: this region had ${eventBudget} notes left and needs more; the region is silent`
          : `too many notes (limit ${eventBudget}); the region is silent`;
        return { ...out, events: [] };
      }
    }
  }
  return out;
}

/** Why one event can't be played, or null. Sample and with_fx come in a later phase. */
function eventProblem(e: Event): string | null {
  if (e.kind === "sample") return "sample is not played yet";
  if (e.fx.length) return "with_fx is not played yet";
  if (!CATALOG.some((c) => c.name === e.synth)) return `unknown synth :${e.synth}`;
  return null;
}

/** One note at its region beat, with the synth's defaults, the code's options, and the sustain cut at the region end. */
function placed(e: Extract<Event, { kind: "note" }>, beat: number, regionBeats: number): TimedNote {
  const params: Record<string, number> = { ...(defaultsOf(e.synth) ?? {}) };
  delete params.note;
  delete params.out_bus;
  for (const [k, v] of Object.entries(e.opts)) if (typeof v === "number") params[k] = v;
  const remaining = regionBeats - beat;
  const attack = params.attack ?? 0, decay = params.decay ?? 0, sustain = params.sustain ?? 0;
  if (attack + decay + sustain > remaining) params.sustain = Math.max(0, remaining - attack - decay);
  return { beat, synth: e.synth, note: e.note, params };
}
