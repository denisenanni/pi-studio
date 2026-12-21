// MIDI recording: while recording, notes from any input (hardware, on-screen keys, musical typing)
// are placed on the timeline using the sequencer's clock; when playback stops they become one new
// region on the target track (one undo step). With cycle on, every pass lands in the same region.

import { useCallback, useEffect, useRef, useState } from "react";
import { onMidi } from "../engine/midi";
import { createLive, type Live } from "../ui/live";
import type { Action } from "./store";
import type { RecMode } from "./takes";
import { emptyPattern, newId, type Note, type Pattern, type Project, type Track } from "./types";

/** What's been recorded so far (drawn live on the track while recording). */
export type RecPreview = {
  trackIds: string[];            // every track the take goes to (the live drawing shows each)
  start: number;                 // bars
  end: number;                   // grows with the playhead (cycle: the cycle end)
  notes: { note: number; start: number; end: number | null }[]; // end null = still held
};

export type RecQuantize = "1/16" | "1/8" | "off";
export const REC_QUANTIZE_LABEL: Record<RecQuantize, string> = { "1/16": "1/16", "1/8": "1/8", off: "Off" };

type Taken = { note: number; velocity: number; start: number; end: number };
type Pending = { note: number; velocity: number; start: number };

type PlaybackApi = {
  playhead: Live<number>;
  play: (countIn?: number) => Promise<void>;
  stop: () => void;
  isPlaying: () => boolean;
  positionAtTime: (unixMs: number) => number | null;
  playing: boolean;
};

const EARLY_TOLERANCE_BARS = 1 / 8; // notes this far into the count-in snap to the start

/** Turn recorded notes into a region on `track`. */
export function buildRecordedRegion(
  notes: Taken[], track: Track, quantize: RecQuantize, range: { start: number; end: number } | null,
): { startBar: number; lengthBars: number; pattern: Pattern; name: string } | null {
  if (!notes.length) return null;
  const spb = quantize === "off" ? 64 : 16;   // steps per bar
  const q = quantize === "1/8" ? 2 : 1;       // grid in steps

  const start = range ? range.start : Math.floor(Math.min(...notes.map((n) => n.start)));
  const end = range ? range.end : Math.max(start + 1, Math.ceil(Math.max(...notes.map((n) => n.end)) - 1e-6));
  const lengthBars = end - start;
  const bars = Math.max(1, Math.ceil(lengthBars - 1e-6));
  const pattern = emptyPattern(bars, spb);
  const steps = pattern.steps;

  for (const n of notes) {
    const step = Math.round(((n.start - start) * spb) / q) * q;
    if (step < 0 || step >= Math.round(lengthBars * spb)) continue;
    const vel = Math.max(1, n.velocity) / 127;
    if (track.kind === "synth") {
      const dur = Math.max(q, Math.round(((n.end - n.start) * spb) / q) * q);
      const note: Note = {
        id: newId("n"), step, note: n.note, duration: Math.min(dur, steps - step),
        velocity: Math.round(vel * 100) / 100, params: {}, rrandParams: {},
      };
      pattern.notes.push(note);
    } else {
      pattern.activeSteps[step] = true;
      const prev = pattern.stepParams[step]?.amp ?? 0;
      pattern.stepParams[step] = { ...(pattern.stepParams[step] ?? {}), amp: Math.round(Math.max(prev, vel) * 100) / 100 };
    }
  }
  if (!pattern.notes.length && !pattern.activeSteps.some(Boolean)) return null;
  return { startBar: start, lengthBars, pattern, name: track.name };
}

export function useRecorder(opts: {
  project: Project;
  /** The armed tracks (or the selected one): each gets the take. */
  targets: Track[];
  quantize: RecQuantize;
  mode: RecMode;
  metronomeOn: boolean;
  playback: PlaybackApi;
  dispatch: (a: Action) => void;
  onMessage: (text: string, error?: boolean) => void;
}) {
  const { playback } = opts;
  const [recording, setRecording] = useState(false);
  const [preview] = useState(() => createLive<RecPreview | null>(null));
  const pushPreview = () => {
    const rec = recRef.current;
    if (!rec) { preview.set(null); return; }
    const notes = [
      ...rec.taken.map((t) => ({ note: t.note, start: t.start, end: t.end })),
      ...[...rec.pending.values()].map((p) => ({ note: p.note, start: p.start, end: null })),
    ];
    preview.set({
      trackIds: rec.trackIds,
      start: rec.cycle ? rec.cycle.start : rec.startBar,
      end: rec.cycle ? rec.cycle.end : Math.max(rec.startBar, rec.lastPos),
      notes,
    });
  };
  const recRef = useRef<{
    trackIds: string[];
    startBar: number;
    cycle: { start: number; end: number } | null;
    taken: Taken[];
    pending: Map<number, Pending>;
    lastPos: number;
  } | null>(null);
  const live = useRef(opts);
  live.current = opts;

  const finish = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    setRecording(false);
    preview.set(null);
    if (!rec) return;
    // Keys still down at the end are cut at the last position.
    for (const p of rec.pending.values()) rec.taken.push({ ...p, end: Math.max(p.start + 1 / 64, rec.lastPos) });
    const { project, quantize, mode, dispatch, onMessage } = live.current;
    const tracks = rec.trackIds.map((id) => project.tracks.find((t) => t.id === id)).filter((t): t is Track => !!t);
    const takes = tracks.flatMap((track) => {
      const take = buildRecordedRegion(rec.taken, track, quantize, rec.cycle);
      return take ? [{ trackId: track.id, take }] : [];
    });
    if (!takes.length) { onMessage("Nothing recorded"); return; }
    dispatch({ type: "recordTakes", takes, mode });
    const n = rec.taken.length;
    const names = takes.map((t) => project.tracks.find((p) => p.id === t.trackId)?.name ?? "").join(", ");
    onMessage(`Recorded ${n} note${n === 1 ? "" : "s"} on ${names}${mode === "replace" ? " (replace)" : ""}`);
  }, []);

  // Follow the playhead (for notes still held at the end).
  useEffect(() => playback.playhead.subscribe(() => {
    const pb = live.current.playback;
    if (recRef.current && pb.isPlaying()) {
      recRef.current.lastPos = pb.playhead.get();
      if (!recRef.current.cycle) pushPreview(); // region grows with the playhead
    }
  }), [playback.playhead]);

  // Playback stopped (Stop / Space / end of song) → the take becomes a region.
  const wasPlaying = useRef(false);
  useEffect(() => {
    if (wasPlaying.current && !playback.playing && recRef.current) finish();
    wasPlaying.current = playback.playing;
  }, [playback.playing, finish]);

  // Capture notes.
  useEffect(() => onMidi((e) => {
    const rec = recRef.current;
    if (!rec || (e.kind !== "on" && e.kind !== "off")) return;
    let pos = live.current.playback.positionAtTime(e.unixMs);
    if (pos === null) return;
    if (e.kind === "on") {
      if (pos < rec.startBar) {
        if (rec.startBar - pos > EARLY_TOLERANCE_BARS) return; // played during the count-in
        pos = rec.startBar;
      }
      const old = rec.pending.get(e.note);
      if (old) rec.taken.push({ ...old, end: pos });
      rec.pending.set(e.note, { note: e.note, velocity: e.velocity, start: pos });
    } else {
      const p = rec.pending.get(e.note);
      if (!p) return;
      rec.pending.delete(e.note);
      // Released after a cycle wrap: hold to the end of the cycle.
      const end = pos < p.start && rec.cycle ? rec.cycle.end : pos;
      rec.taken.push({ ...p, end: Math.max(end, p.start + 1 / 64) });
    }
    pushPreview();
  }), []);

  const startRecording = useCallback(async () => {
    const { targets, project, metronomeOn, onMessage } = live.current;
    if (!targets.length) { onMessage("Select or arm a track to record on", true); return; }
    const pb = live.current.playback;
    const startBar = pb.playhead.get();
    const { cycle } = project;
    const cycleOn = cycle.on && cycle.endBar > cycle.startBar && startBar < cycle.endBar;
    recRef.current = {
      trackIds: targets.map((t) => t.id),
      startBar, // punch-in when already playing: records from the current position
      cycle: cycleOn ? { start: cycle.startBar, end: cycle.endBar } : null,
      taken: [],
      pending: new Map(),
      lastPos: startBar,
    };
    setRecording(true);
    pushPreview();
    if (!pb.isPlaying()) await pb.play(metronomeOn ? 1 : 0); // 1-bar count-in with the click on
  }, []);

  const toggleRecord = useCallback(() => {
    if (recRef.current) live.current.playback.stop(); // stopping finishes the take
    else void startRecording();
  }, [startRecording]);

  /** Drop the take in progress without saving it (e.g. another song is being loaded). */
  const cancel = useCallback(() => {
    recRef.current = null;
    setRecording(false);
    preview.set(null);
  }, [preview]);

  return { recording, toggleRecord, preview, cancel };
}

