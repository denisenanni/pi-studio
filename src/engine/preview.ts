// Immediate auditions (editor clicks, library browsing). Arrangement playback is scheduled by
// the Rust sequencer (see transport.ts); these go straight to scsynth.

import { getEngine, getNextNodeId, getSample, samplePlayerFor, type OscArg, type OscMsg } from "./client";
import { previewTarget, syncMixer, trackNodes } from "./mixer";
import type { Pattern, Project, Track } from "../project/types";
import { sampleSend } from "../project/sampleControls";
import { isUserSample } from "../project/types";
import { isSampleReady, loadUserSample, sampleProblem } from "./userSamples";

/** Sonic Pi time params are in beats; scsynth wants seconds. */
const BEAT_PARAMS = new Set(["attack", "decay", "sustain", "release"]);
const isBeatParam = (k: string) => BEAT_PARAMS.has(k) || k.endsWith("_slide");

function kv(params: Record<string, number>, beatSec: number): OscArg[] {
  const args: OscArg[] = [];
  for (const [k, v] of Object.entries(params)) args.push(k, isBeatParam(k) ? v * beatSec : v);
  return args;
}

/**
 * Envelope (in beats) for a note of `durBeats`: the note length is held, then released.
 * - no release set → release = note length (plucked decay over the note, Sonic Pi style)
 * - release set    → sustain fills the note length (minus attack/decay), release follows
 * An explicit `sustain` param wins.
 */
/** Must match `note_envelope` in src-tauri/src/engine/sequencer.rs. */
export function noteEnvelope(params: Record<string, number>, durBeats: number) {
  const attack = params.attack ?? 0;
  const decay = params.decay ?? 0;
  if (params.release === undefined) {
    return { attack, sustain: params.sustain ?? 0, release: durBeats };
  }
  const release = params.release;
  const sustain = params.sustain ?? Math.max(0, durBeats - attack - decay);
  return { attack, sustain, release };
}

// ── Audition (editor/library previews) ──────────────────────────────────────

/** Play one note on a track's instrument right now, through its channel strip. */
export function previewNote(project: Project, track: Track, midi: number, velocity = 0.8, lengthBeats = 0.5) {
  const e = getEngine();
  if (!e) return;
  syncMixer(project);
  const nodes = trackNodes(track.id);
  if (!nodes) return;
  const beatSec = 60 / project.bpm;
  const params = { ...track.params };
  delete params.amp; delete params.note; delete params.out_bus;
  const env = noteEnvelope(params, lengthBeats);
  e.sendBundle([{
    address: "/s_new",
    args: [`sonic-pi-${track.synth}`, getNextNodeId(), 0, nodes.synthGroup, "note", midi,
      "amp", (track.params.amp ?? 1) * velocity, "out_bus", nodes.bus, ...kv({ ...params, ...env }, beatSec)],
  }]);
}

/** Trigger a track's sample right now, through its channel strip. */
export function previewSample(project: Project, track: Track, stepParams: Record<string, number> = {}, pattern?: Pattern, step = 0) {
  const e = getEngine();
  const s = getSample(track.sample);
  if (!e || !s) return;
  syncMixer(project);
  const nodes = trackNodes(track.id);
  if (!nodes) return;
  // The same player and values a hit of this track sends (sampleSend), so the click sounds like playback.
  // The step's own random ranges count too, as they do for that hit.
  const randomKeys = [...Object.keys(track.rrandParams), ...Object.keys(pattern?.stepRrandParams[step] ?? {})];
  const send = sampleSend(track, pattern, stepParams, project, s, randomKeys);
  // With a random rate the click has no draw: it takes the factor (the reverse sign, the stretch and the pitch).
  const params = { ...send.params };
  if (send.rateFactor !== undefined) params.rate = (params.rate ?? 1) * send.rateFactor;
  e.sendBundle([{
    address: "/s_new",
    args: [send.synthdef, getNextNodeId(), 0, nodes.synthGroup, "buf", s.bufnum, "out_bus", nodes.bus, ...kv(params, 60 / project.bpm)],
  }]);
}

// ── Library preview (no track needed) ──────────────────────────────────────

let libraryPreviewNode: number | null = null;

/** The engine that owned the library preview is gone: forget its node (never free it on the new server). */
export function forgetLibraryPreview() {
  libraryPreviewNode = null;
}

function playLibraryPreview(build: (id: number, group: number, bus: number) => OscMsg) {
  const e = getEngine();
  const target = previewTarget();
  if (!e || !target) return;
  const msgs: OscMsg[] = [];
  if (libraryPreviewNode !== null) msgs.push({ address: "/n_free", args: [libraryPreviewNode] });
  libraryPreviewNode = getNextNodeId();
  msgs.push(build(libraryPreviewNode, target.group, target.bus));
  e.sendBundle(msgs);
}

// Each library click gets a number. An imported sample loads before it plays; a load that finishes after a later
// click (or Stop) plays nothing.
let libraryClick = 0;

/** Audition a Sonic Pi synth from the library (one note, ~1 s). */
export function previewLibrarySynth(synth: string, midi = 60) {
  libraryClick++;
  playLibraryPreview((id, group, bus) => ({
    address: "/s_new",
    args: [`sonic-pi-${synth}`, id, 0, group, "note", midi, "amp", 0.7, "out_bus", bus, "release", 0.9],
  }));
}

/** Audition a sample from the library. An imported sample (`user:` id) loads first. Starting another preview
 *  (or calling stop) cuts it, and a load still running is then cancelled. */
export function previewLibrarySample(name: string, onFailure?: (message: string) => void) {
  const click = ++libraryClick;
  if (!isUserSample(name)) {
    playLibrarySample(name);
    return;
  }
  void loadUserSample(name).then(() => {
    if (click !== libraryClick) return;
    if (!isSampleReady(name)) {
      onFailure?.(sampleProblem(name) ?? "The sample could not be loaded.");
      return;
    }
    playLibrarySample(name);
  });
}

function playLibrarySample(name: string) {
  const s = getSample(name);
  if (!s) return;
  playLibraryPreview((id, group, bus) => ({
    address: "/s_new",
    args: [samplePlayerFor(s), id, 0, group, "buf", s.bufnum, "amp", 0.8, "out_bus", bus],
  }));
}

export function stopLibraryPreview() {
  libraryClick++;
  if (libraryPreviewNode === null) return;
  getEngine()?.send("/n_free", libraryPreviewNode);
  libraryPreviewNode = null;
}
