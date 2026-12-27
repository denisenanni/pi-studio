// Export the arrangement as a Sonic Pi program that plays the same song.
//
// Mirrors the playback rules (Rust sequencer) so the file sounds like PiStudio:
// - same note envelope (`noteEnvelope`), notes cut at the region end
// - loop stretching → `beat_stretch:`
// - per-track volume/pan → `with_fx :pan, amp:, pan:`; track FX chain → nested `with_fx`
// - Main fader/balance → one `with_fx :pan` around everything
// - muted / non-soloed tracks are left out; the metronome is never exported
// Structure: per track a block of wrappers; inside, one `in_thread` per region that sleeps until
// the region starts, then plays its pattern (whole repeats as `N.times do … end`).

import { beatText, num, pitchText } from "./format";
import { noteEnvelope } from "../engine/preview";
import { dbToAmp, isAudible } from "../engine/mixer";
import { sampleOptions } from "./sampleControls";
import { codeRbForSong, type CodeRbResult } from "./codeRb";
import type { TableState } from "../code/randomTable";
import { isUserSample, sampleLabel, type Note, type Pattern, type Project, type Region, type RrandRange, type Track, type TrackFx } from "./types";

const NOTE_NAMES = ["c", "cs", "d", "ds", "e", "f", "fs", "g", "gs", "a", "as", "b"];
const EPS = 1e-6;

/** A note as a Ruby symbol (a whole pitch) or a literal pitch (full digits). */
const noteSym = (midi: number) => (Number.isInteger(midi) && midi >= 12 ? `:${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}` : pitchText(midi));
// A negative bound is kept as it is: sustain -1 means auto and is not a time.
const rr = ([lo, hi]: RrandRange, scale = 1) => `rrand(${num(lo < 0 ? lo : lo * scale)}, ${num(hi < 0 ? hi : hi * scale)})`;
const sym = (s: string) => (/^[a-z_][a-z0-9_]*$/.test(s) ? `:${s}` : `"${s.replace(/"/g, '\\"')}"`);

/** A Ruby string that reads back as the same text: single quotes, with only \\ and ' escaped (no #{} interpolation). */
export function rbString(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** Where each imported sample's file is, by id: the library file the sample plays (also the converted WAV of an MP3). */
export type SamplePaths = ReadonlyMap<string, string>;
const comment = (s: string) => s.replace(/[\r\n]+/g, " ");

type Opts = Record<string, string>; // option name → Ruby expression

const optsStr = (o: Opts) => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(", ");

function mergeOpts(fixed: Record<string, number>[], rrand: Record<string, RrandRange>[], skip: string[] = []): Opts {
  const out: Opts = {};
  for (const p of fixed) for (const [k, v] of Object.entries(p)) if (!skip.includes(k)) out[k] = num(v);
  for (const r of rrand) for (const [k, v] of Object.entries(r)) if (!skip.includes(k)) out[k] = rr(v);
  return out;
}

/** Midpoint value of a param (fixed or random) — used where the envelope needs a number. */
function midValue(key: string, fixed: Record<string, number>[], rrand: Record<string, RrandRange>[]): number | undefined {
  let v: number | undefined;
  for (const p of fixed) if (key in p) v = p[key];
  for (const r of rrand) if (key in r) v = (r[key][0] + r[key][1]) / 2;
  return v;
}

// ── One line per note / hit ─────────────────────────────────────────────────

function noteLine(t: Track, n: Note, durBeats: number): string {
  const fixed = [t.params, n.params];
  const rand = [t.rrandParams, n.rrandParams];
  const o: Opts = {};

  const ampR = n.rrandParams.amp ?? t.rrandParams.amp;
  o.amp = ampR ? rr(ampR, n.velocity) : num((midValue("amp", fixed, []) ?? 1) * n.velocity);

  // Envelope: same rule as playback. Random attack/decay use their midpoint to size the sustain.
  const envIn: Record<string, number> = {};
  for (const k of ["attack", "decay", "sustain", "release"]) {
    const v = midValue(k, fixed, rand);
    if (v !== undefined) envIn[k] = v;
  }
  const env = noteEnvelope(envIn, durBeats);
  const randOr = (k: string, v: number) => {
    const r = n.rrandParams[k] ?? t.rrandParams[k];
    return r ? rr(r) : num(v);
  };
  if (env.attack) o.attack = randOr("attack", env.attack);
  if (envIn.decay !== undefined) o.decay = randOr("decay", envIn.decay);
  o.sustain = envIn.sustain !== undefined ? randOr("sustain", env.sustain) : beatText(env.sustain);
  o.release = envIn.release !== undefined ? randOr("release", env.release) : beatText(env.release);

  Object.assign(o, mergeOpts(fixed, rand, ["amp", "attack", "decay", "sustain", "release", "note", "out_bus"]));
  return `play ${noteSym(n.note)}, ${optsStr(o)}`;
}

const SAMPLE_SECONDS = ["attack", "decay", "sustain", "release"];

function hitLine(t: Track, p: Pattern, step: number, project: Project, paths: SamplePaths): string {
  // The same options the engine's values come from (sampleOptions): defaults left out, rpitch summed.
  const raw = sampleOptions(t, p, p.stepParams[step] ?? {}, project);
  const o: Opts = {};
  // Sonic Pi does not scale a sample's envelope by tempo, so its attack, decay, sustain and release are seconds.
  // The song keeps beats (the engine scales them); the export converts them at the song's tempo.
  const toSeconds = 60 / project.bpm;
  for (const [k, v] of Object.entries(raw)) o[k] = num(SAMPLE_SECONDS.includes(k) ? v * toSeconds : v);
  // A random rate replaces the rate; a reversed track keeps its direction, so the draw gets the minus sign.
  const reversed = (raw.rate ?? 1) < 0;
  for (const r of [t.rrandParams, p.stepRrandParams[step] ?? {}]) for (const [k, v] of Object.entries(r)) {
    if (k === "buf" || k === "out_bus") continue;
    o[k] = k === "rate" && reversed ? `-${rr(v)}` : SAMPLE_SECONDS.includes(k) ? rr(v, toSeconds) : rr(v);
  }
  const rest = optsStr(o);
  // A user sample plays its library file; a bundled one is named by its symbol.
  const file = paths.get(t.sample);
  const ref = isUserSample(t.sample) && file !== undefined ? rbString(file) : sym(t.sample);
  return `sample ${ref}${rest ? `, ${rest}` : ""}`;
}

// ── Regions ─────────────────────────────────────────────────────────────────

/**
 * Lines for pattern steps k in [kFrom, kTo) (k counts steps from the pattern origin, repeating).
 * Times are relative to `t0Step`; notes are cut at `cutBeat` (relative to t0Step). Ends with a
 * sleep up to the window end so consecutive windows line up.
 */
function windowLines(t: Track, p: Pattern, project: Project, kFrom: number, kTo: number, t0Step: number, cutBeat: number, paths: SamplePaths): string[] {
  const beatsPerBar = project.timeSignature[0];
  const stepBeats = (p.bars * beatsPerBar) / p.steps;
  const lines: string[] = [];
  let cursor = (kFrom - t0Step) * stepBeats;
  const sleepTo = (beat: number) => {
    const d = beat - cursor;
    if (d > EPS) lines.push(`sleep ${beatText(d)}`);
    cursor = Math.max(cursor, beat);
  };

  for (let k = Math.ceil(kFrom - EPS); k < kTo - EPS; k++) {
    const local = ((k % p.steps) + p.steps) % p.steps;
    const at = (k - t0Step) * stepBeats;
    const events: string[] = [];
    if (t.kind === "synth") {
      for (const n of p.notes) {
        if (n.step !== local) continue;
        const dur = Math.min(n.duration * stepBeats, cutBeat - at);
        if (dur > EPS) events.push(noteLine(t, n, dur));
      }
    } else if (p.activeSteps[local]) {
      events.push(hitLine(t, p, local, project, paths));
    }
    if (events.length) { sleepTo(at); lines.push(...events); }
  }
  sleepTo((kTo - t0Step) * stepBeats);
  return lines;
}

function regionLines(t: Track, r: Region, project: Project, paths: SamplePaths): string[] {
  const p = r.pattern;
  const stepsPerBar = p.steps / p.bars;
  const offSteps = (r.patternOffset ?? 0) * stepsPerBar;
  const lenSteps = r.lengthBars * stepsPerBar;
  const beatsPerBar = project.timeSignature[0];
  const lenBeats = r.lengthBars * beatsPerBar;
  const lines: string[] = [];

  const crossesPassEnd = t.kind === "synth" && p.notes.some((n) => n.step + n.duration > p.steps);
  let passes = offSteps === 0 ? Math.floor(lenSteps / p.steps + EPS) : 0;
  const exact = passes > 0 && Math.abs(passes * p.steps - lenSteps) < EPS;
  if (exact && crossesPassEnd) passes -= 1; // last pass must cut notes at the region end → written out

  if (passes > 0) {
    const body = windowLines(t, p, project, 0, p.steps, 0, Infinity, paths);
    if (passes === 1) lines.push(...body);
    else lines.push(`${passes}.times do`, ...body.map((l) => `  ${l}`), "end");
  }
  const restFrom = offSteps + passes * p.steps;
  const restTo = offSteps + lenSteps;
  if (restTo - restFrom > EPS) {
    lines.push(...windowLines(t, p, project, restFrom, restTo, offSteps, lenBeats, paths));
  }
  // Trailing sleeps aren't needed at the end of a thread.
  while (lines.length && lines[lines.length - 1].startsWith("sleep ")) lines.pop();
  return lines;
}

// ── Tracks & song ───────────────────────────────────────────────────────────

function fxLine(f: TrackFx): string {
  const o = optsStr(Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, num(v)])));
  return `with_fx ${sym(f.fxKey)}${o ? `, ${o}` : ""} do`;
}

function indent(lines: string[], by = "  "): string[] {
  return lines.map((l) => (l ? by + l : l));
}

const barLabel = (r: Region) => {
  const a = r.startBar + 1;
  const b = r.startBar + r.lengthBars;
  return Number.isInteger(r.lengthBars) && r.lengthBars === 1 ? `bar ${num(a)}` : `bars ${num(a)}–${num(b)}`;
};

function trackBlock(t: Track, project: Project, results: Map<string, CodeRbResult>, paths: SamplePaths): string[] {
  const beatsPerBar = project.timeSignature[0];
  const regions = project.regions.filter((r) => r.trackId === t.id).sort((a, b) => a.startBar - b.startBar);
  const instrument = t.kind === "synth" ? `synth :${t.synth}` : isUserSample(t.sample) ? `sample ${comment(sampleLabel(project, t.sample))}` : `sample :${t.sample}`;
  const out: string[] = [`# ── ${comment(t.name)} (${instrument}) ──`];
  if (!regions.length) return [...out, "# (no regions)", ""];

  let body: string[] = [];
  for (const r of regions) {
    let lines: string[];
    if (r.code) {
      // A code region is written as its code. One that cannot be written is left out with its reason (the
      // export flow refuses before this point, so a comment here only marks a region the check missed).
      const res = results.get(r.id) ?? { lines: [], refusals: ["it was not checked"], warnings: [] };
      if (res.refusals.length) {
        body.push(`# NOT EXPORTED: ${comment(r.name)} · ${barLabel(r)}: ${comment(res.refusals.join("; "))}`);
        continue;
      }
      lines = res.lines;
    } else {
      lines = regionLines(t, r, project, paths);
    }
    if (!lines.length) continue;
    const start = r.startBar * beatsPerBar;
    body.push(
      `in_thread do # ${comment(r.name)} · ${barLabel(r)}`,
      ...(t.kind === "synth" ? [`  use_synth :${t.synth}`] : []),
      ...(start > EPS ? [`  sleep ${beatText(start)}`] : []),
      ...indent(lines),
      "end",
    );
  }

  // Effects: the first in the chain is closest to the sound → innermost.
  const fx = t.fxChain.filter((f) => !f.bypass);
  for (const f of fx) body = [fxLine(f), ...indent(body), "end"];
  // Channel strip (fader + pan) outermost.
  const amp = dbToAmp(t.volumeDb);
  body = [`with_fx :pan, pan: ${num(t.pan)}, amp: ${num(amp)} do # ${num(t.volumeDb)} dB`, ...indent(body), "end"];
  const bypassed = t.fxChain.filter((f) => f.bypass).map((f) => f.fxKey);
  if (bypassed.length) out.push(`# bypassed FX (not exported): ${bypassed.join(", ")}`);
  return [...out, ...body, ""];
}

const audibleTracks = (project: Project) => {
  const anySolo = project.tracks.some((t) => t.solo);
  return {
    audible: project.tracks.filter((t) => isAudible(t, anySolo)),
    silent: project.tracks.filter((t) => !isAudible(t, anySolo)),
  };
};

/** Every code region the export writes (on audible tracks): the reasons it refuses, and its warnings. */
export function checkCodeForRb(project: Project, table: TableState): { refusals: string[]; warnings: string[] } {
  const refusals: string[] = [];
  const warnings: string[] = [];
  for (const [id, res] of codeRbForSong(project, table)) {
    const r = project.regions.find((x) => x.id === id)!;
    for (const m of res.refusals) refusals.push(`${r.name} (${barLabel(r)}): ${m}`);
    warnings.push(...res.warnings);
  }
  return { refusals, warnings };
}

/** The Sonic Pi program for the song. `table` is the random table's state (code that draws numbers needs it). */
export function exportRb(project: Project, table: TableState = { status: "idle" }, paths: SamplePaths = new Map()): string {
  const { audible, silent } = audibleTracks(project);
  const endBar = Math.max(0, ...project.regions.filter((r) => audible.some((t) => t.id === r.trackId)).map((r) => r.startBar + r.lengthBars));
  const results = codeRbForSong(project, table);

  let body: string[] = [];
  for (const t of audible) body.push(...trackBlock(t, project, results, paths));
  while (body.length && body[body.length - 1] === "") body.pop();

  const masterDb = project.masterDb ?? 0;
  const masterPan = project.masterPan ?? 0;
  if (masterDb !== 0 || masterPan !== 0) {
    body = [`with_fx :pan, pan: ${num(masterPan)}, amp: ${num(dbToAmp(masterDb))} do # Main ${num(masterDb)} dB`, ...indent(body), "end"];
  }

  const [num_, den] = project.timeSignature;
  const header = [
    `# ${comment(project.name)} — exported from PiStudio`,
    `# ${project.bpm} BPM · ${num_}/${den} · ${project.key.root} ${project.key.scale} · ${num(endBar)} bars`,
    "# Each region runs in its own thread, starting at its position on the timeline (in beats).",
    ...(silent.length ? [`# Left out (muted / not soloed): ${silent.map((t) => comment(t.name)).join(", ")}`] : []),
    ...(audible.some((t) => t.kind === "sample" && isUserSample(t.sample))
      ? ["# Some sample lines play files on this Mac (their full paths are below): this song only runs on this Mac."] : []),
    "",
    `use_bpm ${num(project.bpm)}`,
    "",
  ];
  return [...header, ...body, ""].join("\n");
}
