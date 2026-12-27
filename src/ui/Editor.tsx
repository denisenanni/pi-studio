// Bottom editor: piano roll for synth regions, step grid for sample regions.
// Edits are drafted locally while dragging and committed once (one undo step) on release.

import { useEffect, useMemo, useRef, useState } from "react";
import { isDialogOpen } from "./Modal";
import { isHandleTarget } from "./keyTarget";
import type { Note, Pattern, Project, Region, Track } from "../project/types";
import { newId, sampleLabel } from "../project/types";
import type { Action } from "../project/store";
import { SCALES } from "../data/scales";
import { previewNote, previewSample } from "../engine/preview";
import { dragPitch, setPitch } from "../project/sampleRate";
import { useLive, type Live } from "./live";
import { useNoteHeld } from "./midiNotes";
import { midiName, NOTE_NAMES } from "./pitchName";
import { hasOwnSound, noteNotice, resizedNote } from "./noteEdit";
const BLACK = new Set([1, 3, 6, 8, 10]);
const MIDI_TOP = 96;     // C7
const MIDI_BOTTOM = 24;  // C1
const ROW_H = 12;
const KEYS_W = 46;
const VEL_H = 56;
const EDGE_PX = 6;
const LENGTH_OPTIONS = [1, 2, 4, 8];

/** A hit's pitch as the strip shows it: +3, -12, or 0. */
function pitchLabel(semitones: number): string {
  return semitones === 0 ? "0" : `${semitones > 0 ? "+" : ""}${semitones}`;
}

function scalePitchClasses(root: string, scale: string): Set<number> {
  const rootIdx = Math.max(0, NOTE_NAMES.findIndex((n) => n === root || n.replace("♯", "#") === root));
  const steps = SCALES.find((s) => s.name === scale)?.steps ?? [];
  const pcs = new Set([rootIdx]);
  let acc = rootIdx;
  for (const st of steps.slice(0, -1)) { acc += st; pcs.add(acc % 12); }
  return pcs;
}

/** Change pattern length in bars, keeping steps-per-bar; drops notes/steps beyond the new end. */
function resizePattern(p: Pattern, bars: number): Pattern {
  const spb = p.steps / p.bars;
  const steps = Math.round(bars * spb);
  const activeSteps = Array.from({ length: steps }, (_, i) => !!p.activeSteps[i % p.steps]);
  // Growing a drum pattern repeats the existing bars; growing a note pattern leaves new bars empty.
  const notes = p.notes.filter((n) => n.step < steps).map((n) => ({ ...n, duration: Math.min(n.duration, steps - n.step) }));
  const stepParams = Object.fromEntries(Object.entries(p.stepParams).filter(([k]) => Number(k) < steps));
  const stepRrandParams = Object.fromEntries(Object.entries(p.stepRrandParams).filter(([k]) => Number(k) < steps));
  return { ...p, bars, steps, notes, activeSteps, stepParams, stepRrandParams, repeatGroups: p.repeatGroups.filter((g) => g.endStep < steps) };
}

interface EditorProps {
  project: Project;
  region: Region | null;
  track: Track | null;
  dispatch: (a: Action) => void;
  playhead: Live<number>;
}

export function Editor({ project, region, track, dispatch, playhead }: EditorProps) {
  if (!region || !track) {
    return (
      <>
        <div className="sx-panel-header">Editor</div>
        <div className="sx-panel-body"><div className="sx-placeholder">Select a region (or double-click one) to edit it</div></div>
      </>
    );
  }
  const p = region.pattern;
  const commit = (pattern: Pattern) => dispatch({ type: "updatePattern", regionId: region.id, pattern });


  return (
    <>
      <div className="sx-panel-header sx-editor-header">
        <div className="sx-tabs">
          <span className="sx-tab on">{track.kind === "synth" ? "Piano Roll" : "Step Grid"}</span>
        </div>
        <span className="sx-editor-title" style={{ ["--rc" as string]: track.color }}>
          {region.name} · {track.kind === "synth" ? track.synth : sampleLabel(project, track.sample)}
        </span>
        <label className="sx-toolbar-group" style={{ marginLeft: "auto" }}>
          <span>Pattern</span>
          <select className="sx-select" value={p.bars} onChange={(e) => commit(resizePattern(p, Number(e.target.value)))}>
            {LENGTH_OPTIONS.map((b) => <option key={b} value={b}>{b} bar{b > 1 ? "s" : ""}</option>)}
          </select>
        </label>
        <span className="sx-editor-hint">
          {track.kind === "synth"
            ? "Click to add · drag to move · drag edge to resize · double-click / ⌫ to delete"
            : "Click or drag to toggle steps · drag bars below for level"}
        </span>
      </div>
      {track.kind === "synth"
        ? <PianoRoll key={region.id} project={project} pattern={p} track={track} onCommit={commit} playhead={playhead} region={region} />
        : <StepGrid key={region.id} project={project} pattern={p} track={track} onCommit={commit} playhead={playhead} region={region} />}
    </>
  );
}

/** Piano-roll key; lights up while that note is held on a MIDI keyboard / the Keyboard panel. */
function RollKey({ midi, onPress }: { midi: number; onPress: () => void }) {
  const held = useNoteHeld(midi);
  return (
    <div
      className={`sx-roll-key ${BLACK.has(midi % 12) ? "black" : "white"} ${held ? "held" : ""}`}
      style={{ height: ROW_H }}
      onPointerDown={onPress}
    >{midi % 12 === 0 ? midiName(midi) : ""}</div>
  );
}

/** Playhead inside the region's pattern (which repeats across the region); hidden outside it. */
function PatternPlayhead({ playhead, region, pxPerBar, offsetPx = 0, snapPx, className }: {
  playhead: Live<number>; region: Region; pxPerBar: number; offsetPx?: number; snapPx?: number; className: string;
}) {
  const bars = region.pattern.bars;
  const pos = useLive(playhead, (bar) => {
    const rel = bar - region.startBar;
    if (rel < 0 || rel >= region.lengthBars) return -1;
    const p = (((rel + (region.patternOffset ?? 0)) % bars) + bars) % bars;
    const px = p * pxPerBar;
    return snapPx ? Math.floor(px / snapPx) * snapPx : px; // step grid highlights whole steps
  });
  if (pos < 0) return null;
  return <div className={className} style={{ transform: `translateX(${offsetPx + pos}px)` }} />;
}

// ── Piano roll ──────────────────────────────────────────────────────────────

type NoteDrag =
  | { kind: "move"; ids: string[]; x0: number; y0: number; started: boolean; base: Pattern; created?: boolean }
  | { kind: "resize"; ids: string[]; x0: number; base: Pattern }
  | { kind: "velocity"; ids: string[]; base: Pattern };

function PianoRoll({ project, pattern, track, onCommit, playhead, region }: {
  project: Project; pattern: Pattern; track: Track; onCommit: (p: Pattern) => void; playhead: Live<number>; region: Region;
}) {
  const [draft, setDraft] = useState<Pattern | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [stepW, setStepW] = useState(22);
  const lastDur = useRef(2);
  const dragRef = useRef<NoteDrag | null>(null);
  const rollRef = useRef<HTMLDivElement>(null);
  const velRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const p = draft ?? pattern;
  const spb = p.steps / p.bars;
  const beatsPerBar = project.timeSignature[0];
  const stepsPerBeat = spb / beatsPerBar;
  const rows = MIDI_TOP - MIDI_BOTTOM + 1;
  const width = p.steps * stepW;
  const inScale = useMemo(() => scalePitchClasses(project.key.root, project.key.scale), [project.key]);

  const live = useRef({ pattern, onCommit, stepW, project, track, selected });
  live.current = { pattern, onCommit, stepW, project, track, selected };

  // Start scrolled to the notes (or around C3–C5).
  useEffect(() => {
    const el = rollRef.current;
    if (!el) return;
    const notes = pattern.notes.map((n) => n.note);
    const center = notes.length ? (Math.max(...notes) + Math.min(...notes)) / 2 : 60;
    el.scrollTop = (MIDI_TOP - center) * ROW_H - el.clientHeight / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fit the pattern to the editor width when it's short.
  useEffect(() => {
    const el = rollRef.current;
    if (!el) return;
    const fit = Math.floor((el.clientWidth - KEYS_W - 8) / pattern.steps);
    setStepW(Math.max(14, Math.min(40, fit)));
  }, [pattern.steps]);

  const pos = (e: { clientX: number; clientY: number }) => {
    const r = gridRef.current!.getBoundingClientRect();
    return { step: Math.floor((e.clientX - r.left) / live.current.stepW), midi: MIDI_TOP - Math.floor((e.clientY - r.top) / ROW_H) };
  };

  useEffect(() => {
    const compute = (e: PointerEvent): Pattern | null => {
      const d = dragRef.current;
      if (!d) return null;
      const sw = live.current.stepW;
      const steps = d.base.steps;
      if (d.kind === "move") {
        if (!d.started && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return null;
        d.started = true;
        const sel = d.base.notes.filter((n) => d.ids.includes(n.id));
        let ds = Math.round((e.clientX - d.x0) / sw);
        let dn = -Math.round((e.clientY - d.y0) / ROW_H);
        ds = Math.max(-Math.min(...sel.map((n) => n.step)), Math.min(ds, steps - Math.max(...sel.map((n) => n.step + n.duration))));
        dn = Math.max(MIDI_BOTTOM - Math.min(...sel.map((n) => n.note)), Math.min(dn, MIDI_TOP - Math.max(...sel.map((n) => n.note))));
        return { ...d.base, notes: d.base.notes.map((n) => (d.ids.includes(n.id) ? { ...n, step: n.step + ds, note: n.note + dn } : n)) };
      }
      if (d.kind === "resize") {
        const dd = Math.round((e.clientX - d.x0) / sw);
        return { ...d.base, notes: d.base.notes.map((n) => (d.ids.includes(n.id) ? resizedNote(n, n.duration + dd, steps) : n)) };
      }
      const r = velRef.current!.getBoundingClientRect();
      const v = Math.max(0.05, Math.min(1, 1 - (e.clientY - r.top) / VEL_H));
      return { ...d.base, notes: d.base.notes.map((n) => (d.ids.includes(n.id) ? { ...n, velocity: Math.round(v * 100) / 100 } : n)) };
    };

    let lastPitch: number | null = null;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const next = compute(e);
      if (next) {
        setDraft(next);
        // Audition the pitch while dragging a single note up/down.
        if (d.kind === "move" && d.ids.length === 1) {
          const n = next.notes.find((x) => x.id === d.ids[0]);
          if (n && n.note !== lastPitch) {
            if (lastPitch !== null) previewNote(live.current.project, live.current.track, n.note, n.velocity, 0.25);
            lastPitch = n.note;
          }
        }
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const next = compute(e);
      dragRef.current = null;
      lastPitch = null;
      setDraft(null);
      if (!next && d.kind === "move" && d.created) { live.current.onCommit(d.base); return; }
      if (next && next !== d.base) {
        if (d.kind === "resize") {
          const n = next.notes.find((x) => x.id === d.ids[0]);
          if (n) lastDur.current = n.duration;
        }
        live.current.onCommit(next);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  // ⌫/Delete removes selected notes (captured before the arrangement's region delete).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isDialogOpen()) return;   // a dialog is open: Delete and the arrows wait for it
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (isHandleTarget(e.target)) return;   // a focused window handle takes its keys (Delete is not a note delete)
      const { selected: sel, pattern: pat, onCommit: commit } = live.current;
      const k = e.key.toLowerCase();
      if ((k === "backspace" || k === "delete") && sel.length) {
        e.preventDefault();
        e.stopImmediatePropagation();
        commit({ ...pat, notes: pat.notes.filter((n) => !sel.includes(n.id)) });
        setSelected([]);
      } else if (e.metaKey && k === "a" && rollRef.current?.matches(":hover")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSelected(pat.notes.map((n) => n.id));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const onGridDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const { step, midi } = pos(e);
    if (step < 0 || step >= p.steps || midi < MIDI_BOTTOM || midi > MIDI_TOP) return;
    if (selected.length && !e.shiftKey) { setSelected([]); return; } // first click just deselects
    const dur = Math.min(lastDur.current, p.steps - step);
    const note: Note = { id: newId("n"), step, note: midi, duration: dur, velocity: 0.8, params: {}, rrandParams: {} };
    const next = { ...p, notes: [...p.notes, note] };
    previewNote(project, track, midi, note.velocity, (dur / stepsPerBeat));
    setSelected([note.id]);
    setDraft(next);
    // The new note can be dragged into place; it's committed (one undo step) on release.
    dragRef.current = { kind: "move", ids: [note.id], x0: e.clientX, y0: e.clientY, started: false, base: next, created: true };
  };

  const onNoteDown = (e: React.PointerEvent, n: Note) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    let ids: string[];
    if (e.shiftKey) ids = selected.includes(n.id) ? selected.filter((x) => x !== n.id) : [...selected, n.id];
    else ids = selected.includes(n.id) ? selected : [n.id];
    setSelected(ids);
    if (!ids.includes(n.id)) return;
    const el = e.currentTarget as HTMLElement;
    const local = e.clientX - el.getBoundingClientRect().left;
    if (local > el.offsetWidth - EDGE_PX) {
      dragRef.current = { kind: "resize", ids, x0: e.clientX, base: pattern };
    } else {
      previewNote(project, track, n.note, n.velocity, n.duration / stepsPerBeat);
      dragRef.current = { kind: "move", ids, x0: e.clientX, y0: e.clientY, started: false, base: pattern };
    }
  };

  const onVelDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const r = velRef.current!.getBoundingClientRect();
    const step = Math.floor((e.clientX - r.left - KEYS_W + velRef.current!.scrollLeft) / stepW);
    const atStep = pattern.notes.filter((n) => n.step === step);
    if (!atStep.length) return;
    const selAt = atStep.filter((n) => selected.includes(n.id));
    const ids = (selAt.length ? selAt : atStep).map((n) => n.id);
    dragRef.current = { kind: "velocity", ids, base: pattern };
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: e.clientX, clientY: e.clientY }));
  };

  const keyRows = useMemo(() => Array.from({ length: rows }, (_, i) => MIDI_TOP - i), [rows]);
  const rowBg = useMemo(() => {
    // One gradient stop pair per row: black keys darker, out-of-scale rows dimmer still.
    const stops: string[] = [];
    keyRows.forEach((m, i) => {
      const pc = m % 12;
      const c = BLACK.has(pc) ? "var(--sx-roll-black)" : "var(--sx-roll-white)";
      const col = inScale.has(pc) ? c : `color-mix(in srgb, ${c} 70%, #000)`;
      stops.push(`${col} ${i * ROW_H}px ${(i + 1) * ROW_H}px`);
    });
    return `linear-gradient(to bottom, ${stops.join(", ")})`;
  }, [keyRows, inScale]);
  const colBg = [
    `repeating-linear-gradient(to right, var(--sx-line-bar) 0 1px, transparent 1px ${spb * stepW}px)`,
    `repeating-linear-gradient(to right, rgba(255,255,255,.08) 0 1px, transparent 1px ${stepsPerBeat * stepW}px)`,
    `repeating-linear-gradient(to right, rgba(255,255,255,.03) 0 1px, transparent 1px ${stepW}px)`,
    `repeating-linear-gradient(to bottom, rgba(0,0,0,.35) 0 1px, transparent 1px ${ROW_H}px)`,
  ].join(", ");

  return (
    <div className="sx-roll">
      <div
        className="sx-roll-scroll"
        ref={rollRef}
        onScroll={(e) => { if (velRef.current) velRef.current.scrollLeft = e.currentTarget.scrollLeft; }}
      >
        <div style={{ display: "flex", width: KEYS_W + width + 8 }}>
          <div className="sx-roll-keys" style={{ width: KEYS_W }}>
            {keyRows.map((m) => (
              <RollKey key={m} midi={m} onPress={() => previewNote(project, track, m, 0.8, 0.5)} />
            ))}
          </div>
          <div
            ref={gridRef}
            className="sx-roll-grid"
            style={{ width, height: rows * ROW_H, backgroundImage: `${colBg}, ${rowBg}` }}
            onPointerDown={onGridDown}
          >
            {p.notes.map((n) => (
              <div
                key={n.id}
                className={`sx-roll-note ${selected.includes(n.id) ? "selected" : ""}`}
                style={{
                  left: n.step * stepW + 1, top: (MIDI_TOP - n.note) * ROW_H + 1,
                  width: n.duration * stepW - 2, height: ROW_H - 2,
                  ["--rc" as string]: track.color, opacity: 0.45 + n.velocity * 0.55,
                }}
                title={[`${midiName(n.note)} · vel ${Math.round(n.velocity * 127)}`, noteNotice(n, track)].filter(Boolean).join(" · ")}
                onPointerDown={(e) => onNoteDown(e, n)}
                onDoubleClick={() => { onCommit({ ...pattern, notes: pattern.notes.filter((x) => x.id !== n.id) }); setSelected([]); }}
              >
                {hasOwnSound(n, track) && (
                  // A converted note stores its own params (the marker says so); the tooltip says which track knobs it overrides.
                  <span className="sx-roll-note-mark" aria-label="stores its own params"
                    style={{ position: "absolute", right: 2, top: 2, width: 4, height: 4, borderRadius: 2, background: "currentColor" }} />
                )}
              </div>
            ))}
            <PatternPlayhead playhead={playhead} region={region} pxPerBar={spb * stepW} className="sx-roll-playhead" />
          </div>
        </div>
      </div>
      <div className="sx-roll-vel" ref={velRef} style={{ height: VEL_H }} onPointerDown={onVelDown}>
        <div style={{ position: "relative", width: KEYS_W + width + 8, height: "100%" }}>
          <div className="sx-roll-vel-label" style={{ width: KEYS_W }}>Velocity</div>
          {p.notes.map((n) => (
            <div
              key={n.id}
              className={`sx-roll-vel-bar ${selected.includes(n.id) ? "selected" : ""}`}
              style={{ left: KEYS_W + n.step * stepW + stepW / 2 - 2, height: n.velocity * (VEL_H - 6), ["--rc" as string]: track.color }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Step grid ───────────────────────────────────────────────────────────────

function StepGrid({ project, pattern, track, onCommit, playhead, region }: {
  project: Project; pattern: Pattern; track: Track; onCommit: (p: Pattern) => void; playhead: Live<number>; region: Region;
}) {
  const [draft, setDraft] = useState<Pattern | null>(null);
  const drag = useRef<
    { kind: "paint"; value: boolean } | { kind: "level"; step: number } |
    { kind: "pitch"; step: number; startY: number; startValue: number } | null
  >(null);
  const draftRef = useRef<Pattern | null>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const pitchRef = useRef<HTMLDivElement>(null);
  const p = draft ?? pattern;
  const spb = p.steps / p.bars;
  const stepsPerBeat = spb / project.timeSignature[0];
  const STEP = 30;
  const LEVEL_H = 56;
  const PITCH_H = 24;

  const setD = (next: Pattern) => { draftRef.current = next; setDraft(next); };
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    const onUp = () => {
      if (!drag.current) return;
      drag.current = null;
      const next = draftRef.current;
      draftRef.current = null;
      setDraft(null);
      if (next) onCommitRef.current(next);
    };
    const onPitchMove = (e: PointerEvent) => pitchMove.current(e.clientY);
    window.addEventListener("pointermove", onPitchMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onPitchMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const toggle = (s: number, value: boolean) => {
    const base = draftRef.current ?? pattern;
    if (base.activeSteps[s] === value) return;
    const activeSteps = [...base.activeSteps];
    activeSteps[s] = value;
    if (value) previewSample(project, track, base.stepParams[s] ?? {}, base, s);
    setD({ ...base, activeSteps });
  };

  // A hit's pitch offset (semitones); the draft is committed on pointer up, or at once on a double-click.
  const setHitPitch = (s: number, semitones: number) => {
    const base = draftRef.current ?? pattern;
    setD({ ...base, stepParams: { ...base.stepParams, [s]: setPitch(base.stepParams[s] ?? {}, semitones) } });
  };
  const commitDraft = () => {
    const next = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (next) onCommitRef.current(next);
  };

  // The pitch drag is followed on the window, so it keeps going when the pointer leaves the strip.
  const pitchMove = useRef<(clientY: number) => void>(() => {});
  pitchMove.current = (clientY) => {
    const d = drag.current;
    if (d?.kind === "pitch") setHitPitch(d.step, dragPitch(d.startValue, clientY - d.startY));
  };

  const setLevel = (s: number, clientY: number) => {
    const r = levelRef.current!.getBoundingClientRect();
    const amp = Math.round(Math.max(0.05, Math.min(1, 1 - (clientY - r.top) / LEVEL_H)) * 100) / 100;
    const base = draftRef.current ?? pattern;
    setD({ ...base, stepParams: { ...base.stepParams, [s]: { ...(base.stepParams[s] ?? {}), amp } } });
  };

  return (
    <div className="sx-steps">
      <div className="sx-steps-scroll">
        <div className="sx-steps-row" style={{ position: "relative" }}>
          <PatternPlayhead playhead={playhead} region={region} pxPerBar={spb * STEP} offsetPx={144} snapPx={STEP} className="sx-steps-now" />
          <div className="sx-steps-label" style={{ ["--rc" as string]: track.color }}>{sampleLabel(project, track.sample)}</div>
          {Array.from({ length: p.steps }, (_, s) => (
            <button
              key={s}
              className={`sx-step ${p.activeSteps[s] ? "on" : ""} ${s % stepsPerBeat === 0 ? "beat" : ""} ${s % spb === 0 ? "bar" : ""}`}
              style={{ width: STEP - 4, ["--rc" as string]: track.color }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const value = !p.activeSteps[s];
                drag.current = { kind: "paint", value };
                toggle(s, value);
              }}
              onPointerEnter={() => { if (drag.current?.kind === "paint") toggle(s, drag.current.value); }}
            />
          ))}
        </div>
        <div className="sx-steps-row">
          <div className="sx-steps-label dim">Level</div>
          <div
            ref={levelRef}
            className="sx-steps-levels"
            style={{ height: LEVEL_H, width: p.steps * STEP - 4 }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d?.kind !== "level") return;
              const r = levelRef.current!.getBoundingClientRect();
              const s = Math.floor((e.clientX - r.left) / STEP);
              if (s >= 0 && s < p.steps && p.activeSteps[s]) setLevel(s, e.clientY);
            }}
            onPointerDown={(e) => {
              const r = levelRef.current!.getBoundingClientRect();
              const s = Math.floor((e.clientX - r.left) / STEP);
              if (s < 0 || s >= p.steps || !p.activeSteps[s]) return;
              drag.current = { kind: "level", step: s };
              setLevel(s, e.clientY);
            }}
          >
            {Array.from({ length: p.steps }, (_, s) => p.activeSteps[s] && (
              <div
                key={s}
                className="sx-steps-level"
                style={{ left: s * STEP + STEP / 2 - 5, height: (p.stepParams[s]?.amp ?? 1) * (LEVEL_H - 4), ["--rc" as string]: track.color }}
              />
            ))}
          </div>
        </div>
        <div className="sx-steps-row">
          <div className="sx-steps-label dim" title="Each hit's pitch in semitones, added to the track's Pitch. Drag up or down; double-click resets to 0.">Pitch</div>
          <div
            ref={pitchRef}
            className="sx-steps-pitches"
            style={{ height: PITCH_H, width: p.steps * STEP - 4 }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const r = pitchRef.current!.getBoundingClientRect();
              const s = Math.floor((e.clientX - r.left) / STEP);
              if (s < 0 || s >= p.steps || !p.activeSteps[s]) return;
              drag.current = { kind: "pitch", step: s, startY: e.clientY, startValue: p.stepParams[s]?.rpitch ?? 0 };
            }}
          >
            {Array.from({ length: p.steps }, (_, s) => p.activeSteps[s] && (
              <div
                key={s}
                data-step={s}
                className="sx-steps-pitch"
                style={{ left: s * STEP, width: STEP - 4 }}
                onDoubleClick={() => { setHitPitch(s, 0); commitDraft(); }}
              >
                {pitchLabel(p.stepParams[s]?.rpitch ?? 0)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
