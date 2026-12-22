// Transport for the arrangement. Playback timing lives in the Rust sequencer; this hook sends it
// snapshots of the project, keeps the mixer graph in sync, and draws the playhead from the
// sequencer's position events (no polling).

import { useCallback, useEffect, useRef, useState } from "react";
import { syncMixer } from "../engine/mixer";
import { initEngine } from "../engine/client";
import { flushPendingEdits } from "./pendingEdits";
import { onTransport, transportPlay, transportStop, transportUpdate, type TransportEvent } from "../engine/transport";
import type { Project } from "./types";
import { createLive } from "../ui/live";

/** Song position from the newest anchor that has already started. */
function positionAt(anchors: TransportEvent[], now: number): number | null {
  let a: TransportEvent | null = null;
  for (const x of anchors) if (x.unixMs <= now) a = x;
  a ??= anchors[0] ?? null;
  if (!a) return null;
  return a.bar + Math.max(0, now - a.unixMs) / a.barMs;
}

export function usePlayback(project: Project, engineReady: boolean, metronomeOn = false) {
  const projectRef = useRef(project);
  projectRef.current = project;
  const optsRef = useRef({ metronome: metronomeOn });
  optsRef.current = { metronome: metronomeOn };

  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  // Playhead as a live value: only the playhead line, LCD and editor marker re-render per frame.
  const [playhead] = useState(() => createLive(0));
  const setPlayheadBar = playhead.set;
  const startBarRef = useRef(0); // where Play starts from (and returns to on Stop)
  const anchorsRef = useRef<TransportEvent[]>([]);
  // Rust numbers each run; events from runs older than the one we started are ignored.
  const runRef = useRef(0);      // run whose events we're following
  const maxSeenRef = useRef(0);  // newest run number seen so far
  const minRunRef = useRef(0);   // first run number that belongs to the current Play

  const setPlayingBoth = (v: boolean) => { playingRef.current = v; setPlaying(v); };
  // Timers that stop playback at a song's natural end. Cleared on unmount: one left running would
  // fire after the window is gone.
  const endTimers = useRef(new Set<number>());
  useEffect(() => () => { endTimers.current.forEach((id) => window.clearTimeout(id)); }, []);

  // Position / state events from Rust.
  useEffect(() => onTransport((e) => {
    maxSeenRef.current = Math.max(maxSeenRef.current, e.run);
    if (e.run < minRunRef.current || e.run < runRef.current) return; // late event from an earlier run
    runRef.current = e.run;
    if (e.playing) {
      // Keep anchors that haven't been superseded by one already in the past.
      const now = Date.now();
      const same = anchorsRef.current.filter((a) => a.run === e.run);
      const current = same.filter((a) => a.unixMs <= now).at(-1); // still in effect until `e` starts
      const kept = same.filter((a) => a === current || a.unixMs > now);
      anchorsRef.current = [...kept, e].sort((a, b) => a.unixMs - b.unixMs);
      if (!playingRef.current) setPlayingBoth(true);
    } else {
      // Natural end of the song (or stop): fire when that moment arrives.
      const wait = Math.max(0, e.unixMs - Date.now());
      const id = window.setTimeout(() => {
        endTimers.current.delete(id);
        if (runRef.current !== e.run) return;
        anchorsRef.current = [];
        setPlayingBoth(false);
      }, wait);
      endTimers.current.add(id);
    }
  }), []);

  // Keep scsynth strips in sync and hand edits to the sequencer while playing.
  useEffect(() => {
    // Edits always reach the sequencer while playing (independent of the status indicator).
    if (playingRef.current) { transportUpdate(project, optsRef.current); return; } // also syncs the mixer
    if (engineReady) syncMixer(project);
  }, [project, engineReady, metronomeOn]);

  // Playhead follows the sequencer clock.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      const pos = positionAt(anchorsRef.current, Date.now());
      if (pos !== null) setPlayheadBar(Math.max(0, pos)); // count-in runs below bar 1
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const start = useCallback((bar: number, countIn = 0) => {
    anchorsRef.current = [];
    minRunRef.current = maxSeenRef.current + 1; // Rust will number this run maxSeen+1 or later
    transportPlay(bar, projectRef.current, optsRef.current, countIn);
    setPlayingBoth(true);
  }, []);

  const play = useCallback(async (countIn = 0) => {
    flushPendingEdits();   // text typed in a code region plays as typed
    await initEngine();
    const from = playhead.get();
    startBarRef.current = from;
    start(from, countIn);
  }, [playhead, start]);

  /** Song position (bars) at a wall-clock time while playing — used to place recorded notes. */
  const positionAtTime = useCallback((unixMs: number) => positionAt(anchorsRef.current, unixMs), []);
  const isPlaying = useCallback(() => playingRef.current, []);

  const stop = useCallback(() => {
    if (playingRef.current) {
      transportStop();
      anchorsRef.current = [];
      setPlayingBoth(false);
      setPlayheadBar(startBarRef.current); // Logic-style: Stop returns to where play started
    } else {
      setPlayheadBar(0); // second Stop goes to the beginning
    }
  }, [setPlayheadBar]);

  const togglePlay = useCallback(() => { if (playingRef.current) stop(); else void play(); }, [play, stop]);

  /** Move the playhead; while playing, playback jumps there. */
  const locate = useCallback((bar: number) => {
    setPlayheadBar(bar);
    startBarRef.current = bar;
    if (playingRef.current) start(bar);
  }, [start, setPlayheadBar]);

  return { playing, playhead, play, stop, togglePlay, locate, positionAtTime, isPlaying };
}
