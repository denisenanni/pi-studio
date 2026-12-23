import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isDialogOpen } from "./Modal";
import { ControlBar, type PanelToggles } from "./ControlBar";
import { Library } from "./Library";
import { ChannelStrip, type DragPhase } from "./ChannelStrip";
import { useMeterEngine } from "./useMeters";
import { FxSlots } from "./FxSlots";
import { stretchEnabled } from "../project/stretch";
import { SamplePanel } from "./SamplePanel";
import { useDocument } from "../project/useDocument";
import { midiSetTarget } from "../engine/midi";
import { bounceCancel, onBounce } from "../engine/transport";
import { SynthPanel } from "./SynthPanel";
import { findSynth } from "../data/synths";
import { BounceOverlay } from "./BounceOverlay";
import { DialogHost } from "./dialogs";
import { applyBounceEvent, overlayGuard, type BounceOverlayState } from "../project/bounce";
import { KeyboardPanel } from "./KeyboardPanel";
import { useMidiNoteEngine } from "./midiNotes";
import { useRecorder, type RecQuantize } from "../project/useRecorder";
import type { RecMode } from "../project/takes";
import { SYNTH_FX_LIST } from "../data/synthFx";
import type { Track } from "../project/types";
import { Tracks, clampZoom, type SnapMode } from "./Tracks";
import { Editor } from "./Editor";
import { useResizable } from "./useResizable";
import { useEngineStatus } from "./useEngineStatus";
import { restartWithMessages } from "../engine/restart";
import { useProjectStore } from "../project/store";
import { usePlayback } from "../project/usePlayback";
import { flushPendingEdits } from "../project/pendingEdits";
import { isTypingTarget } from "./keyTarget";
import { CodeEditor } from "./CodeEditor";
import { subscribePlaybackNotice } from "../engine/notice";
import "./theme.css";

const MAIN_COLOR = "#b9bbc1";

function readToggles(): PanelToggles {
  const fallback = { library: true, inspector: true, editor: true, mixer: false, keyboard: false };
  try {
    const raw = localStorage.getItem("sx-panels");
    if (raw) return { ...fallback, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return fallback;
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
  } catch { /* ignore */ }
  return fallback;
}
function store(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

const NOTE_LABEL: Record<string, string> = { major: "major", minor: "minor" };

export function AppShell() {
  const engine = useEngineStatus();
  const { state, dispatch, undo, redo } = useProjectStore();
  const { project, selection } = state;
  const [panels, setPanels] = useState<PanelToggles>(readToggles);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [barPx, setBarPx] = useState<number>(() => clampZoom(readStored("sx-zoom", 96)));
  const [snap, setSnap] = useState<SnapMode>(() => readStored<SnapMode>("sx-snap", "bar"));
  const playback = usePlayback(project, engine.kind === "ready", metronomeOn);
  const { playing, playhead, play, stop, togglePlay, locate } = playback;
  // Record toggle is created further down (needs the target track); keys reach it through this ref.
  const toggleRecordRef = useRef<() => void>(() => {});

  const zoom = useCallback((px: number) => { const z = clampZoom(px); setBarPx(z); store("sx-zoom", z); }, []);
  const changeSnap = useCallback((s: SnapMode) => { setSnap(s); store("sx-snap", s); }, []);

  const library = useResizable({ storageKey: "sx-w-library", initial: 230, min: 170, max: 420, axis: "x" });
  const inspector = useResizable({ storageKey: "sx-w-inspector", initial: 210, min: 180, max: 320, axis: "x" });
  const bottom = useResizable({ storageKey: "sx-h-bottom", initial: 280, min: 140, max: 640, axis: "y", direction: -1 });

  const togglePanel = useCallback((key: keyof PanelToggles) => {
    setPanels((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Editor, mixer and keyboard share the bottom area — opening one closes the others.
      const bottomPanels = ["editor", "mixer", "keyboard"] as const;
      if ((bottomPanels as readonly string[]).includes(key) && next[key]) {
        for (const b of bottomPanels) if (b !== key) next[b] = false;
      }
      try { localStorage.setItem("sx-panels", JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const openEditor = useCallback(() => {
    setPanels((prev) => {
      if (prev.editor) return prev;
      const next = { ...prev, editor: true, mixer: false, keyboard: false };
      try { localStorage.setItem("sx-panels", JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // Bottom-of-window messages.
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  // The timer that hides the toast. Kept so a new toast replaces it and unmounting clears it: a
  // timer left running would fire after the window is gone.
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((text: string, error = false, ms = 4000) => {
    setToast({ text, error });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = undefined;
      setToast((t) => (t?.text === text ? null : t));
    }, ms);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Bounce in progress (realtime): overlay + result messages.
  const [bounce, setBounce] = useState<BounceOverlayState>(null);
  const bounceGuard = useRef(overlayGuard()).current;
  bounceGuard.sync(bounce !== null);
  useEffect(() => onBounce((e) => {
    setBounce((b) => applyBounceEvent(b, e).overlay);
    const { toast } = applyBounceEvent(null, e); // the message doesn't depend on the overlay
    if (toast) showToast(toast.text, toast.error, toast.ms);
  }), [showToast]);
  // Playback notices (a code region that could not play, the random table) show as an error toast.
  useEffect(() => subscribePlaybackNotice((text) => {
    if (text) showToast(text, true, 8000);
  }), [showToast]);
  // Edit menu → undo / redo / select all (text fields keep their own behaviour).
  const onEditCommand = useCallback((id: "undo" | "redo" | "select-all") => {
    const el = document.activeElement;
    const inText = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    // The code text keeps its own undo: the app's (one step per typing burst) applies there.
    const inCode = el instanceof HTMLElement && el.dataset.codeText !== undefined;
    if (id === "select-all") {
      if (inText) (el as HTMLInputElement).select();
      else dispatch({ type: "selectRegions", regionIds: projectRef.current.regions.map((r) => r.id) });
    } else if (inText && !inCode) {
      document.execCommand(id);
    } else {
      flushPendingEdits();   // what is typed is one step before the undo or redo
      if (id === "undo") undo();
      else redo();
    }
  }, [dispatch, undo, redo]);
  const projectRef = useRef(project);
  projectRef.current = project;

  // The song as a file: menu bar commands, Save prompts, autosave, reopen on launch.
  // Loading another song stops the transport (and drops a take in progress), playhead to bar 1.
  const recorderCancelRef = useRef<() => void>(() => {});
  // Stop the playback and put the playhead at bar 1 (the same for a load and a restart).
  const stopAndRewind = useCallback(() => {
    if (playback.isPlaying()) stop();
    locate(0);
  }, [playback, stop, locate]);
  // A load also drops a take in progress. A restart does not: it is like Stop, which finishes and keeps the take.
  const onBeforeLoad = useCallback(() => {
    recorderCancelRef.current();
    stopAndRewind();
  }, [stopAndRewind]);
  const onBeforeRestart = stopAndRewind;
  const onBeforeBounce = useCallback(() => {
    recorderCancelRef.current();
    if (playback.isPlaying()) stop();
  }, [playback, stop]);
  // The guard is also set here, not only on render: an Export fired before the re-render must see it.
  const onBounceStarted = useCallback((fileName: string) => { bounceGuard.started(); setBounce({ name: fileName, seconds: 0, total: 0 }); }, [bounceGuard]);
  const onBounceStartFailed = useCallback(() => { bounceGuard.failed(); setBounce(null); }, [bounceGuard]);
  const isBouncing = useCallback(() => bounceGuard.active(), [bounceGuard]);
  const doc = useDocument({ project, dispatch, onMessage: showToast, onEditCommand, onBeforeLoad, onBeforeRestart, onBeforeBounce, onBounceStarted, onBounceStartFailed, isBouncing });
  const exportSong = doc.exportCode;

  // After picking a value in any dropdown, give focus back so key commands (C, K, Space…) work again.
  useEffect(() => {
    const onChange = (e: Event) => { if (e.target instanceof HTMLSelectElement) e.target.blur(); };
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
  }, []);

  // Key commands.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen()) return;   // a dialog is open: the app's shortcuts wait for it
      // While bouncing, only Esc (cancel) does anything.
      if (bounceGuard.active()) {
        e.preventDefault();
        if (e.key === "Escape") bounceCancel();
        return;
      }
      if (isTypingTarget(e.target)) return;   // typing is text, not a shortcut or a note
      const k = e.key.toLowerCase();
      const sel = selection.regionIds;
      if (e.metaKey) {
        if (k === "k") { e.preventDefault(); togglePanel("keyboard"); return; }
        if ((k === "backspace" || k === "delete") && selection.trackId) {
          e.preventDefault();
          dispatch({ type: "deleteTrack", trackId: selection.trackId });
          return;
        }
        if (k === "d") { e.preventDefault(); if (sel.length) dispatch({ type: "duplicateRegions", regionIds: sel }); return; }
        if (k === "t") {
          // Split at playhead: selected regions, or everything under the playhead on the selected track.
          e.preventDefault();
          const playheadBar = playhead.get();
          const ids = sel.length
            ? sel
            : project.regions.filter((r) => r.trackId === selection.trackId && r.startBar < playheadBar && r.startBar + r.lengthBars > playheadBar).map((r) => r.id);
          if (ids.length) dispatch({ type: "splitRegions", regionIds: ids, atBar: playheadBar });
          return;
        }
        if (k === "=" || k === "+") { e.preventDefault(); zoom(barPx * 1.25); return; }
        if (k === "-") { e.preventDefault(); zoom(barPx / 1.25); return; }
        return;
      }
      if (e.ctrlKey || e.altKey) return;
      if ((k === "backspace" || k === "delete") && sel.length) { e.preventDefault(); dispatch({ type: "deleteRegions", regionIds: sel }); return; }
      if (k === " ") { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); togglePlay(); return; }
      if (k === "enter" || k === "home") { locate(0); return; }
      if (k === "r") { e.preventDefault(); toggleRecordRef.current(); return; }
      const map: Record<string, keyof PanelToggles> = { y: "library", i: "inspector", e: "editor", x: "mixer" };
      if (map[k]) { e.preventDefault(); togglePanel(map[k]); }
      if (k === "c") dispatch({ type: "setCycle", on: !project.cycle.on });
      if (k === "k") setMetronomeOn((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel, undo, redo, dispatch, project, selection, playhead, barPx, zoom, togglePlay, locate]);

  const selectedTrack = project.tracks.find((t) => t.id === selection.trackId) ?? null;

  // Record-arm (several tracks: Shift-click adds one) and recording quantise.
  const [armedIds, setArmedIds] = useState<string[]>([]);
  const [recQuantize, setRecQuantize] = useState<RecQuantize>(() => readStored<RecQuantize>("sx-rec-q", "1/16"));
  const [recMode, setRecMode] = useState<RecMode>(() => readStored<RecMode>("sx-rec-mode", "merge"));
  // Armed tracks in project order. A take goes to all of them; with none armed, to the selected one.
  const armedTracks = project.tracks.filter((t) => armedIds.includes(t.id));
  // The tracks a take goes to, and that the MIDI keyboard plays. Memoised: the MIDI target is re-sent when this changes.
  const recordTargets = useMemo(() => {
    const armed = project.tracks.filter((t) => armedIds.includes(t.id));
    return armed.length ? armed : selectedTrack ? [selectedTrack] : [];
  }, [project.tracks, armedIds, selectedTrack]);
  const recorder = useRecorder({
    project, targets: recordTargets, quantize: recQuantize, mode: recMode, metronomeOn, playback, dispatch, onMessage: showToast,
  });
  toggleRecordRef.current = recorder.toggleRecord;
  recorderCancelRef.current = recorder.cancel;
  // A deleted track can't stay armed.
  useEffect(() => {
    const kept = armedIds.filter((id) => project.tracks.some((t) => t.id === id));
    if (kept.length !== armedIds.length) setArmedIds(kept);
  }, [armedIds, project.tracks]);
  // Plain click: arm only this track (click the only armed one again to disarm). Shift-click: add or remove it.
  const onArm = (trackId: string, extend: boolean) => setArmedIds((ids) => {
    if (extend) return ids.includes(trackId) ? ids.filter((id) => id !== trackId) : [...ids, trackId];
    return ids.length === 1 && ids[0] === trackId ? [] : [trackId];
  });

  // The MIDI keyboard plays every armed track, else the selected one (live, straight from Rust).
  const engineReady = engine.kind === "ready";
  useEffect(() => {
    // The MIDI keyboard is silent during a bounce (it would be recorded).
    if (engineReady) midiSetTarget(project, bounce ? [] : recordTargets);
    // Re-send when those tracks (instrument, params, mixer nodes) or the tempo change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordTargets, project.bpm, engineReady, bounce !== null]);
  const bottomOpen = panels.editor || panels.mixer || panels.keyboard;

  // Channel strips: a drag's first event makes one undo step; the rest update live without undo.
  useMeterEngine();
  useMidiNoteEngine();
  const trackStrip = (t: Track) => ({
    name: t.name,
    color: t.color,
    volumeDb: t.volumeDb,
    pan: t.pan,
    mute: t.mute,
    solo: t.solo,
    meterId: t.id,
    fx: t.fxChain.map((f) => ({ label: SYNTH_FX_LIST.find((d) => d.key === f.fxKey)?.label ?? f.fxKey, bypass: !!f.bypass })),
    onVolume: (db: number, ph: DragPhase) => {
      if (ph === "start") dispatch({ type: "checkpoint" });
      dispatch({ type: "updateTrack", trackId: t.id, patch: { volumeDb: db }, undoable: false });
    },
    onPan: (pan: number, ph: DragPhase) => {
      if (ph === "start") dispatch({ type: "checkpoint" });
      dispatch({ type: "updateTrack", trackId: t.id, patch: { pan }, undoable: false });
    },
    onMute: () => dispatch({ type: "updateTrack", trackId: t.id, patch: { mute: !t.mute } }),
    onSolo: () => dispatch({ type: "updateTrack", trackId: t.id, patch: { solo: !t.solo } }),
  });
  const mainStrip = {
    name: "Main",
    color: MAIN_COLOR,
    panLabel: "Bal",
    volumeDb: project.masterDb ?? 0,
    pan: project.masterPan ?? 0,
    meterId: "main",
    onPan: (pan: number, ph: DragPhase) => {
      if (ph === "start") dispatch({ type: "checkpoint" });
      dispatch({ type: "setMasterPan", pan, undoable: false });
    },
    onVolume: (db: number, ph: DragPhase) => {
      if (ph === "start") dispatch({ type: "checkpoint" });
      dispatch({ type: "setMasterDb", db, undoable: false });
    },
  };
  const editRegion = project.regions.find((r) => r.id === selection.regionIds[0]) ?? null;
  const editTrack = editRegion ? project.tracks.find((t) => t.id === editRegion.trackId) ?? null : null;

  return (
    <div className="sx-app">
      {toast && <div className={`sx-toast ${toast.error ? "error" : ""}`}>{toast.text}</div>}
      {bounce && <BounceOverlay name={bounce.name} seconds={bounce.seconds} total={bounce.total} onCancel={bounceCancel} />}
      <DialogHost />
      <ControlBar
        isPlaying={playing}
        cycleOn={project.cycle.on}
        onRestartEngine={() => void restartWithMessages(project, showToast, { beforeRestart: onBeforeRestart })}
        metronomeOn={metronomeOn}
        playhead={playhead}
        bpm={project.bpm}
        timeSignature={project.timeSignature}
        keyLabel={`${project.key.root} ${NOTE_LABEL[project.key.scale] ?? project.key.scale}`}
        panels={panels}
        engine={engine.kind}
        onPlay={() => { if (!playing) void play(); }}
        onStop={stop}
        onToStart={() => locate(0)}
        onToggleCycle={() => dispatch({ type: "setCycle", on: !project.cycle.on })}
        onToggleMetronome={() => setMetronomeOn((v) => !v)}
        onBpmChange={(bpm) => dispatch({ type: "setBpm", bpm })}
        onTogglePanel={togglePanel}
        onExport={() => void exportSong()}
        isRecording={recorder.recording}
        onRecord={recorder.toggleRecord}
      />

      <div className="sx-main">
        {panels.library && (
          <>
            <Library width={library.size} />
            <div className={`sx-resize-v ${library.dragging ? "dragging" : ""}`} {...library.handleProps} />
          </>
        )}

        {panels.inspector && (
          <>
            <aside className="sx-panel sx-inspector" style={{ width: inspector.size }}>
              <div className="sx-panel-header">Inspector</div>
              <div className="sx-panel-body" style={{ display: "flex", flexDirection: "column" }}>
                <div className="sx-placeholder" style={{ height: "auto", padding: "12px 10px" }}>
                  {selectedTrack
                    ? `${selectedTrack.name} · ${selectedTrack.kind === "synth" ? (findSynth(selectedTrack.synth)?.label ?? selectedTrack.synth) : selectedTrack.sample}`
                    : "No track selected"}
                </div>
                {selectedTrack?.kind === "sample" && <SamplePanel key={selectedTrack.id} track={selectedTrack} dispatch={dispatch} />}
                {selectedTrack?.kind === "sample" && (
                  <label className="sx-inspector-option" title="Play the sample at the speed that fills its pattern length exactly (Sonic Pi's beat_stretch). Keeps loops in time at any tempo.">
                    <input
                      type="checkbox"
                      checked={stretchEnabled(selectedTrack)}
                      onChange={(e) => dispatch({ type: "updateTrack", trackId: selectedTrack.id, patch: { stretch: e.target.checked } })}
                    />
                    Stretch to pattern length
                  </label>
                )}
                {selectedTrack?.kind === "synth" && <SynthPanel track={selectedTrack} dispatch={dispatch}
                  codeRegions={project.regions.some((r) => r.trackId === selectedTrack.id && r.code !== undefined)} />}
                {selectedTrack && <FxSlots track={selectedTrack} dispatch={dispatch} />}
                <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                  {selectedTrack && (
                    <ChannelStrip {...trackStrip(selectedTrack)} fx={undefined} />
                  )}
                  <ChannelStrip {...mainStrip} />
                </div>
              </div>
            </aside>
            <div className={`sx-resize-v ${inspector.dragging ? "dragging" : ""}`} {...inspector.handleProps} />
          </>
        )}

        <div className="sx-center">
          <Tracks
            project={project}
            selection={selection}
            barPx={barPx}
            playhead={playhead}
            snap={snap}
            dispatch={dispatch}
            onSnapChange={changeSnap}
            onZoom={zoom}
            onSetPlayhead={locate}
            onOpenEditor={openEditor}
            armedIds={armedIds}
            onArm={onArm}
            recQuantize={recQuantize}
            onRecQuantize={(q) => { setRecQuantize(q); store("sx-rec-q", q); }}
            recMode={recMode}
            onRecMode={(m) => { setRecMode(m); store("sx-rec-mode", m); }}
            recPreview={recorder.preview}
          />

          {bottomOpen && (
            <>
              <div className={`sx-resize-h ${bottom.dragging ? "dragging" : ""}`} {...bottom.handleProps} />
              <section className="sx-panel sx-editor" style={{ height: bottom.size }}>
                {panels.editor ? (
                  editRegion?.code && editTrack
                    ? <CodeEditor key={editRegion.id} project={project} region={editRegion} track={editTrack} dispatch={dispatch} />
                    : <Editor project={project} region={editRegion} track={editTrack} dispatch={dispatch} playhead={playhead} />
                ) : panels.keyboard ? (
                  <KeyboardPanel targetName={recordTargets.map((t) => t.name).join(", ") || null} armed={armedTracks.length > 0} />
                ) : (
                  <>
                    <div className="sx-panel-header">Mixer</div>
                    <div className="sx-mixer-body">
                      {project.tracks.map((t) => (
                        <ChannelStrip key={t.id} {...trackStrip(t)} />
                      ))}
                      <ChannelStrip {...mainStrip} />
                    </div>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

