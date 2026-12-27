import { memo, useEffect, useReducer, useRef, useState, type ReactElement } from "react";
import { useLibrary } from "../engine/libraryApi";
import { subscribeUserSamples, sampleFailure } from "../engine/userSamples";
import { trackBadge, type TrackBadge } from "./trackBadge";
import { isDialogOpen } from "./Modal";
import type { Pattern, Project, Region, Track } from "../project/types";
import { emptyPattern, sampleLabel } from "../project/types";
import type { Action, Selection } from "../project/store";
import { IconDrum, IconPlus, IconSynth } from "./icons";
import { onLibraryDrag, setDropAim, type LibraryItem } from "./libraryDrag";
import { useLive, type Live } from "./live";
import { libraryDropActions } from "../project/dropDefaults";
import { dropHintFor, placeAt, type Landing, type Outcome } from "./trackDropTarget";
import { newTrackFx } from "./FxSlots";
import { newSeed, STARTER_CODE } from "../code/ghost";
import { CodeGhostPreview } from "./GhostNotes";
import { REC_QUANTIZE_LABEL, type RecPreview, type RecQuantize } from "../project/useRecorder";
import { REC_MODE_LABEL, type RecMode } from "../project/takes";

export const TRACK_H = 56;
const RULER_H = 32;
const CYCLE_BAND_H = 15;
/** Grab distance (px) for the cycle range's edges. */
const CYCLE_EDGE_PX = 6;
const DRAG_THRESHOLD_PX = 3;
const RESIZE_HANDLE_PX = 7;

export type SnapMode = "bar" | "beat" | "sixteenth";
export const SNAP_LABEL: Record<SnapMode, string> = { bar: "Bar", beat: "Beat", sixteenth: "1/16" };

/** Grid size in bars for a snap mode. */
export function gridBars(snap: SnapMode, beatsPerBar: number): number {
  if (snap === "bar") return 1;
  if (snap === "beat") return 1 / beatsPerBar;
  return 1 / (beatsPerBar * 4);
}

const snapTo = (bars: number, grid: number) => Math.round(bars / grid) * grid;

interface TracksProps {
  project: Project;
  selection: Selection;
  barPx: number;
  playhead: Live<number>;
  snap: SnapMode;
  dispatch: (a: Action) => void;
  onSnapChange: (s: SnapMode) => void;
  onZoom: (barPx: number) => void;
  onSetPlayhead: (bar: number) => void;
  onOpenEditor: () => void;
  armedIds: string[];
  /** Plain click arms only this track; `extend` (Shift-click) adds or removes it. */
  onArm: (trackId: string, extend: boolean) => void;
  recQuantize: RecQuantize;
  onRecQuantize: (q: RecQuantize) => void;
  recMode: RecMode;
  onRecMode: (m: RecMode) => void;
  recPreview: Live<RecPreview | null>;
}

type Drag =
  | { kind: "move"; ids: string[]; anchor: Region; x0: number; y0: number; started: boolean; copy: boolean; wasSelected: boolean }
  | { kind: "resize"; region: Region; x0: number }
  // Cycle band: draw a new range, move the range, or drag one of its edges.
  | { kind: "cycle"; mode: "new" | "move" | "start" | "end"; anchorBar: number; orig: { start: number; end: number }; x0: number; started: boolean };

type DragView = { dxBars: number; dTracks: number; resizeLen?: number; cycle?: { start: number; end: number } };

export function Tracks(props: TracksProps) {
  const { project, selection, barPx, playhead, snap, dispatch, onSnapChange, onZoom, onSetPlayhead, onOpenEditor, armedIds, onArm, recQuantize, onRecQuantize, recMode, onRecMode, recPreview } = props;
  const { tracks, regions, cycle, lengthBars, timeSignature } = project;
  const beatsPerBar = timeSignature[0];
  // The badges: missing samples (once the library has been read) and failed loads (the registry says when one fails).
  const library = useLibrary();
  const libraryIds = library.loaded ? new Set(library.samples.map((x) => x.id)) : null;
  const [, bumpBadges] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeUserSamples((_id, status) => { if (status === "failed") bumpBadges(); }), []);
  const grid = gridBars(snap, beatsPerBar);
  const anySolo = tracks.some((t) => t.solo);
  const width = lengthBars * barPx;

  const lanesRef = useRef<HTMLDivElement>(null);
  const headersRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [view, setView] = useState<DragView | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; trackId: string; regionIds?: string[] } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ landing: Landing } | { refused: string } | null>(null);

  // Latest values for the window listeners without re-binding them.
  const live = useRef({ barPx, grid, tracks, regions, dispatch, cycle, lengthBars });
  live.current = { barPx, grid, tracks, regions, dispatch, cycle, lengthBars };

  /** Bar position under a clientX, in the lanes' content coordinates. */
  const barAt = (clientX: number) => {
    const el = lanesRef.current!;
    return (clientX - el.getBoundingClientRect().left + el.scrollLeft) / live.current.barPx;
  };

  useEffect(() => {
    const compute = (e: PointerEvent): DragView | null => {
      const d = dragRef.current;
      if (!d) return null;
      const { barPx: bp, grid: g, tracks: ts, regions: rs, lengthBars: lb } = live.current;
      if (d.kind === "move") {
        if (!d.started && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_THRESHOLD_PX) return null;
        d.started = true;
        d.copy = e.altKey;
        const newStart = Math.max(0, snapTo(d.anchor.startBar + (e.clientX - d.x0) / bp, g));
        let dx = newStart - d.anchor.startBar;
        const minStart = Math.min(...rs.filter((r) => d.ids.includes(r.id)).map((r) => r.startBar));
        if (minStart + dx < 0) dx = -minStart;
        const ti = ts.findIndex((t) => t.id === d.anchor.trackId);
        const rawDt = Math.round((e.clientY - d.y0) / TRACK_H);
        const dt = Math.min(ts.length - 1 - ti, Math.max(-ti, rawDt));
        return { dxBars: dx, dTracks: dt };
      }
      if (d.kind === "resize") {
        const end = snapTo(d.region.startBar + d.region.lengthBars + (e.clientX - d.x0) / bp, g);
        return { dxBars: 0, dTracks: 0, resizeLen: Math.max(g, end - d.region.startBar) };
      }
      // cycle
      if (!d.started && Math.abs(e.clientX - d.x0) < DRAG_THRESHOLD_PX) return null;
      d.started = true;
      const sg = Math.max(g, 1 / 4);
      const cur = Math.min(lb, Math.max(0, snapTo(barAt(e.clientX), sg)));
      const { start: s0, end: e0 } = d.orig;
      let start: number, end: number;
      if (d.mode === "move") {
        const len = e0 - s0;
        start = Math.min(lb - len, Math.max(0, snapTo(s0 + (e.clientX - d.x0) / bp, sg)));
        end = start + len;
      } else if (d.mode === "start") {
        start = Math.min(cur, e0 - sg); end = e0;
      } else if (d.mode === "end") {
        start = s0; end = Math.max(cur, s0 + sg);
      } else {
        start = Math.min(d.anchorBar, cur); end = Math.max(d.anchorBar, cur);
      }
      return end - start > 0 ? { dxBars: 0, dTracks: 0, cycle: { start, end } } : null;
    };

    const onMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      setView(compute(e));
    };

    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const v = compute(e);
      const { dispatch: send, cycle: cyc } = live.current;
      dragRef.current = null;
      setView(null);
      if (d.kind === "move") {
        if (!d.started) {
          // Plain click on an already-selected region narrows the selection to it.
          if (d.wasSelected && !e.shiftKey && !e.metaKey) send({ type: "selectRegions", regionIds: [d.anchor.id] });
          return;
        }
        if (v) send({ type: "moveRegions", regionIds: d.ids, deltaBars: v.dxBars, trackDelta: v.dTracks, copy: d.copy });
      } else if (d.kind === "resize") {
        if (v?.resizeLen !== undefined && v.resizeLen !== d.region.lengthBars) {
          send({ type: "resizeRegion", regionId: d.region.id, lengthBars: v.resizeLen });
        }
      } else if (d.kind === "cycle") {
        if (v?.cycle) send({ type: "setCycle", on: true, startBar: v.cycle.start, endBar: v.cycle.end });
        else if (!d.started) send({ type: "setCycle", on: !cyc.on });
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

  // Drops (Library items and Finder files) land by the rules in trackDropTarget; this only measures the pointer.
  const projectRef = useRef(project);
  projectRef.current = project;
  useEffect(() => {
    const outcomeAt = (kind: LibraryItem["kind"], label: string, x: number, y: number): Outcome | null => {
      const head = headersRef.current;
      const el = lanesRef.current;
      if (!el || !head) return null;
      const { tracks: ts, barPx: bp, grid: g } = { ...live.current };
      const hr = head.getBoundingClientRect();
      const lr = el.getBoundingClientRect();
      const place = placeAt(x, y, {
        headers: { left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom },
        lanes: { left: lr.left, top: lr.top, right: lr.right, bottom: lr.bottom },
        scrollTop: el.scrollTop, scrollLeft: el.scrollLeft, barPx: bp, grid: g, rulerH: RULER_H, trackH: TRACK_H,
      });
      const slots = ts.map((t) => ({ id: t.id, kind: t.kind, name: t.name, fxCount: t.fxChain.length }));
      return dropHintFor(place, { kind, label }, slots);
    };
    // A file's landing is decided at release (e.landing); a Library drag is measured here, at each event.
    setDropAim((x, y, kind) => outcomeAt(kind, "", x, y));
    const off = onLibraryDrag((e) => {
      const o = e.phase === "cancel" ? null : e.landing ?? outcomeAt(e.item.kind, e.item.label, e.clientX, e.clientY);
      if (e.phase === "move") {
        setDropHint(o === null ? null : "refused" in o ? { refused: o.refused } : { landing: o });
        return;
      }
      setDropHint(null);
      if (!o || "refused" in o || e.phase !== "drop") return;
      const send = live.current.dispatch;
      const track = o.trackId ? projectRef.current.tracks.find((t) => t.id === o.trackId) ?? null : null;
      if (o.fx) {
        if (!track) return;
        send({ type: "updateTrack", trackId: track.id, patch: { fxChain: [...track.fxChain, newTrackFx(e.item.name)] } });
        send({ type: "selectTrack", trackId: track.id });
        return;
      }
      const item = { kind: e.item.kind as "synth" | "sample", name: e.item.name, label: e.item.label, fileName: e.item.fileName };
      for (const a of libraryDropActions(item, { track, bar: o.bar }, projectRef.current)) send(a);
    });
    return () => { off(); setDropAim(null); };
  }, []);

  // ⌘/Ctrl + wheel zooms the timeline around the pointer.
  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      const bp = live.current.barPx;
      const next = clampZoom(bp * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
      const px = e.clientX - el.getBoundingClientRect().left;
      const barUnder = (px + el.scrollLeft) / bp;
      onZoom(next);
      requestAnimationFrame(() => { el.scrollLeft = barUnder * next - px; });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoom]);

  const startRegionDrag = (e: React.PointerEvent, r: Region) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const additive = e.shiftKey || e.metaKey;
    const wasSelected = selection.regionIds.includes(r.id);
    let ids: string[];
    if (additive) {
      ids = wasSelected ? selection.regionIds.filter((id) => id !== r.id) : [...selection.regionIds, r.id];
    } else {
      ids = wasSelected ? selection.regionIds : [r.id];
    }
    dispatch({ type: "selectRegions", regionIds: ids, trackId: r.trackId });
    if (additive && wasSelected) return; // just deselected it

    const el = e.currentTarget as HTMLElement;
    const localX = e.clientX - el.getBoundingClientRect().left;
    if (localX > el.offsetWidth - RESIZE_HANDLE_PX) {
      dragRef.current = { kind: "resize", region: r, x0: e.clientX };
    } else {
      dragRef.current = { kind: "move", ids, anchor: r, x0: e.clientX, y0: e.clientY, started: false, copy: false, wasSelected: wasSelected && !additive };
    }
  };

  const onRulerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
    const bar = barAt(e.clientX);
    if (y < CYCLE_BAND_H) {
      // Edges resize, the middle moves, empty band draws a new range (the range is shown even when off).
      const x = bar * barPx, sx = cycle.startBar * barPx, ex = cycle.endBar * barPx;
      const mode = Math.abs(x - sx) <= CYCLE_EDGE_PX ? "start"
        : Math.abs(x - ex) <= CYCLE_EDGE_PX ? "end"
        : x > sx && x < ex ? "move"
        : "new";
      dragRef.current = {
        kind: "cycle", mode, anchorBar: Math.max(0, snapTo(bar, Math.max(grid, 1 / 4))),
        orig: { start: cycle.startBar, end: cycle.endBar }, x0: e.clientX, started: false,
      };
    } else {
      onSetPlayhead(Math.max(0, Math.min(lengthBars, snapTo(bar, grid))));
    }
  };

  const regionMenuItems = (ids: string[]): MenuItem[] => {
    const at = playhead.get();
    const underPlayhead = regions.some((r) => ids.includes(r.id) && r.startBar < at && r.startBar + r.lengthBars > at);
    return [
      { label: ids.length > 1 ? `Duplicate ${ids.length} Regions` : "Duplicate Region", shortcut: "⌘D", run: () => dispatch({ type: "duplicateRegions", regionIds: ids }) },
      ...(underPlayhead ? [{ label: "Split at Playhead", shortcut: "⌘T", run: () => dispatch({ type: "splitRegions", regionIds: ids, atBar: at }) }] : []),
      { label: ids.length > 1 ? `Delete ${ids.length} Regions` : "Delete Region", shortcut: "⌫", danger: true, run: () => dispatch({ type: "deleteRegions", regionIds: ids }) },
      { separator: true, label: "—", run: () => {} },
    ];
  };

  const openRegionMenu = (e: React.MouseEvent, r: Region) => {
    e.preventDefault();
    e.stopPropagation();
    // Right-clicking an unselected region selects just it (like Logic).
    const ids = selection.regionIds.includes(r.id) ? selection.regionIds : [r.id];
    if (ids !== selection.regionIds) dispatch({ type: "selectRegions", regionIds: ids, trackId: r.trackId });
    setMenu({ x: e.clientX, y: e.clientY, trackId: r.trackId, regionIds: ids });
  };

  /** A code region on a synth track, after its last region, with the starter code. */
  const addCodeRegion = (trackId: string) => {
    const end = Math.max(0, ...regions.filter((r) => r.trackId === trackId).map((r) => r.startBar + r.lengthBars));
    dispatch({ type: "addCodeRegion", trackId, startBar: Math.ceil(end), lengthBars: 4, source: STARTER_CODE, seed: newSeed(0) });
  };

  const addEmptyRegion = (e: React.MouseEvent, t: Track) => {
    const start = Math.max(0, Math.floor(barAt(e.clientX)));
    dispatch({ type: "addRegion", trackId: t.id, startBar: start, lengthBars: 1, pattern: emptyPattern(1) });
  };

  const showBeats = barPx / beatsPerBar >= 14;
  const laneBg = [
    `repeating-linear-gradient(to right, var(--sx-line-bar) 0 1px, transparent 1px ${barPx}px)`,
    showBeats ? `repeating-linear-gradient(to right, var(--sx-line-soft) 0 1px, transparent 1px ${barPx / beatsPerBar}px)` : null,
  ].filter(Boolean).join(", ");

  // The range stays visible (greyed) when the cycle is off, like Logic.
  const shownCycle = view?.cycle ? { ...view.cycle, on: true } : { start: cycle.startBar, end: cycle.endBar, on: cycle.on };
  const draggingIds = dragRef.current?.kind === "move" && view ? dragRef.current.ids : [];
  const resizingId = dragRef.current?.kind === "resize" && view ? dragRef.current.region.id : null;
  const copying = dragRef.current?.kind === "move" && dragRef.current.copy;

  return (
    <section className="sx-tracks" data-drop-zone="tracks">
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          ...(menu.regionIds?.length ? regionMenuItems(menu.regionIds) : []),
          ...(project.tracks.find((t) => t.id === menu.trackId)?.kind === "synth"
            ? [{ label: "New Code Region", run: () => addCodeRegion(menu.trackId) }] : []),
          { label: "Rename Track", run: () => setRenamingId(menu.trackId) },
          { label: "Duplicate Track", run: () => dispatch({ type: "duplicateTrack", trackId: menu.trackId }) },
          { label: "Delete Track", shortcut: "⌘⌫", danger: true, run: () => dispatch({ type: "deleteTrack", trackId: menu.trackId }) },
        ]} />
      )}
      <div className="sx-tracks-toolbar">
        <span>Tracks</span>
        <div className="sx-toolbar-group" style={{ marginLeft: "auto" }}>
          <span>Snap</span>
          <select className="sx-select" value={snap} onChange={(e) => onSnapChange(e.target.value as SnapMode)}>
            {(Object.keys(SNAP_LABEL) as SnapMode[]).map((s) => <option key={s} value={s}>{SNAP_LABEL[s]}</option>)}
          </select>
        </div>
        <div className="sx-toolbar-group" title="Recording quantise: where recorded notes snap to">
          <span>Rec Q</span>
          <select className="sx-select" value={recQuantize} onChange={(e) => onRecQuantize(e.target.value as RecQuantize)}>
            {(Object.keys(REC_QUANTIZE_LABEL) as RecQuantize[]).map((q) => <option key={q} value={q}>{REC_QUANTIZE_LABEL[q]}</option>)}
          </select>
          <select
            className="sx-select" value={recMode} onChange={(e) => onRecMode(e.target.value as RecMode)}
            title="Merge: add recorded notes into the region underneath · Replace: recorded bars replace what was there"
          >
            {(Object.keys(REC_MODE_LABEL) as RecMode[]).map((m) => <option key={m} value={m}>{REC_MODE_LABEL[m]}</option>)}
          </select>
        </div>
        <div className="sx-toolbar-group">
          <button className="sx-mini-btn" title="Zoom out (⌘−)" onClick={() => onZoom(clampZoom(barPx / 1.25))}>−</button>
          <input
            className="sx-zoom" type="range" min={ZOOM_MIN} max={ZOOM_MAX} value={barPx}
            onChange={(e) => onZoom(Number(e.target.value))} title="Zoom"
          />
          <button className="sx-mini-btn" title="Zoom in (⌘=)" onClick={() => onZoom(clampZoom(barPx * 1.25))}>+</button>
        </div>
      </div>
      <div className="sx-tracks-grid">
        <div className="sx-track-headers" ref={headersRef}>
          <div className="sx-ruler-corner">
            <button
              className="sx-mini-btn" title="New synth track"
              onClick={() => dispatch({ type: "addTrack", track: { name: `Synth ${tracks.filter((t) => t.kind === "synth").length + 1}`, kind: "synth", synth: "beep" } })}
            ><IconPlus /></button>
          </div>
          {tracks.map((t) => (
            <TrackHeader
              key={t.id}
              track={t}
              source={t.kind === "synth" ? t.synth : sampleLabel(project, t.sample)}
              badge={trackBadge(t, project, libraryIds, t.kind === "sample" ? sampleFailure(t.sample) : null)}
              selected={selection.trackId === t.id}
              dimmed={t.mute || (anySolo && !t.solo)}
              dispatch={dispatch}
              onMenu={(x, y) => setMenu({ x, y, trackId: t.id })}
              renaming={renamingId === t.id}
              onRename={(name) => {
                setRenamingId(null);
                if (name !== null && name.trim() && name.trim() !== t.name) {
                  dispatch({ type: "updateTrack", trackId: t.id, patch: { name: name.trim() } });
                }
              }}
              onStartRename={() => setRenamingId(t.id)}
              armed={armedIds.includes(t.id)}
              onArm={(extend) => onArm(t.id, extend)}
            />
          ))}
          <div style={{ height: 200, flex: "none" }} />
        </div>
        <div
          className="sx-lanes"
          ref={lanesRef}
          data-drop-zone="tracks"
          onScroll={(e) => { if (headersRef.current) headersRef.current.scrollTop = e.currentTarget.scrollTop; }}
        >
          <div style={{ width, position: "relative", minHeight: "100%", paddingBottom: 200 }}>
            <div className="sx-ruler" onPointerDown={onRulerDown}>
              <div className="sx-cycle-band" style={{ height: CYCLE_BAND_H }} />
              {shownCycle.end > shownCycle.start && (
                <div
                  className={`sx-cycle-range ${shownCycle.on ? "" : "off"}`}
                  style={{ left: shownCycle.start * barPx, width: (shownCycle.end - shownCycle.start) * barPx, height: CYCLE_BAND_H - 2 }}
                  title={shownCycle.on ? "Cycle on: drag to move, drag an edge to resize, click to turn off (C)" : "Cycle off: click to turn on (C)"}
                >
                  <div className="sx-cycle-edge left" />
                  <div className="sx-cycle-edge right" />
                </div>
              )}
              {Array.from({ length: lengthBars }, (_, i) => (
                <div key={i} className="sx-ruler-bar" style={{ left: i * barPx, top: CYCLE_BAND_H - 1 }}>{i + 1}</div>
              ))}
              {showBeats && Array.from({ length: lengthBars * beatsPerBar }, (_, i) => (i % beatsPerBar === 0 ? null : (
                <div key={`b${i}`} className="sx-ruler-beat" style={{ left: (i / beatsPerBar) * barPx }} />
              )))}
            </div>
            {tracks.map((t) => (
              <div
                key={t.id}
                className="sx-lane"
                style={{ backgroundImage: laneBg }}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    dispatch({ type: "selectTrack", trackId: t.id });
                  }
                }}
                onDoubleClick={(e) => { if (e.target === e.currentTarget) addEmptyRegion(e, t); }}
                onContextMenu={(e) => {
                  if (e.target !== e.currentTarget) return;
                  e.preventDefault();
                  dispatch({ type: "selectTrack", trackId: t.id });
                  setMenu({ x: e.clientX, y: e.clientY, trackId: t.id });
                }}
              >
                {regions.filter((r) => r.trackId === t.id).map((r) => {
                  const dragging = draggingIds.includes(r.id);
                  return (
                    <RegionBlock
                      key={r.id}
                      region={r}
                      track={t}
                      barPx={barPx}
                      beatsPerBar={beatsPerBar}
                      selected={selection.regionIds.includes(r.id)}
                      muted={t.mute || (anySolo && !t.solo)}
                      offsetX={dragging ? view!.dxBars * barPx : 0}
                      offsetY={dragging ? view!.dTracks * TRACK_H : 0}
                      lengthOverride={resizingId === r.id ? view!.resizeLen : undefined}
                      ghost={dragging}
                      leaveCopy={dragging && copying}
                      onPointerDown={startRegionDrag}
                      onDoubleClick={onOpenEditor}
                      onContextMenu={openRegionMenu}
                    />
                  );
                })}
              </div>
            ))}
            {dropHint && "landing" in dropHint && (() => {
              const L = dropHint.landing;
              return (
                <div
                  className={`sx-drop-hint ${L.swap ? "swap" : "new"}`}
                  style={{ top: RULER_H + L.row * TRACK_H, height: TRACK_H, left: L.swap ? 0 : L.bar * barPx, right: L.swap ? 0 : undefined, width: L.swap ? undefined : 4 * barPx }}
                >
                  {L.label.startsWith("Add ") ? L.label : L.swap ? `Replace instrument with ${L.label}` : `New track: ${L.label}`}
                </div>
              );
            })()}
            {dropHint && "refused" in dropHint && (
              <div className="sx-drop-refused" role="status" style={{ position: "absolute", left: 8, top: RULER_H + 8, zIndex: 5, maxWidth: 360, padding: "6px 10px", borderRadius: 6, background: "var(--sx-panel-2, #2a2a2e)", color: "var(--sx-text, #eee)", border: "1px solid #c0504d", fontSize: 12, pointerEvents: "none" }}>
                Can’t drop here: {dropHint.refused}
              </div>
            )}
            <RecordingOverlay preview={recPreview} tracks={tracks} barPx={barPx} />
            <PlayheadLine playhead={playhead} barPx={barPx} height={RULER_H + tracks.length * TRACK_H} />
          </div>
        </div>
      </div>
    </section>
  );
}

/** The take being recorded, drawn on its track while recording (red, grows with the playhead). */
function RecordingOverlay({ preview, tracks, barPx }: { preview: Live<RecPreview | null>; tracks: Track[]; barPx: number }) {
  const rec = useLive(preview);
  if (!rec) return null;
  return (
    <>
      {tracks.map((t, row) => (rec.trackIds.includes(t.id) ? <RecordingTake key={t.id} rec={rec} row={row} barPx={barPx} /> : null))}
    </>
  );
}

function RecordingTake({ rec, row, barPx }: { rec: RecPreview; row: number; barPx: number }) {
  const width = Math.max(4, (rec.end - rec.start) * barPx);
  const pitches = rec.notes.map((n) => n.note);
  const lo = pitches.length ? Math.min(...pitches) : 60;
  const span = Math.max(12, (pitches.length ? Math.max(...pitches) : 60) - lo + 1);
  const H = TRACK_H - 6 - 14;
  return (
    <div className="sx-rec-take" style={{ left: rec.start * barPx, top: RULER_H + row * TRACK_H + 3, width, height: TRACK_H - 6 }}>
      <div className="sx-rec-take-title">● Recording{rec.notes.length ? ` · ${rec.notes.length}` : ""}</div>
      <svg width={width} height={H} style={{ display: "block" }}>
        {rec.notes.map((n, i) => {
          const x = (n.start - rec.start) * barPx;
          const end = n.end ?? rec.end;
          const w = Math.max(3, (Math.max(end, n.start) - n.start) * barPx);
          const y = H - 3 - ((n.note - lo) / span) * (H - 6);
          return <rect key={i} x={x} y={y - 2} width={w} height={3} rx={1} className={n.end === null ? "held" : ""} />;
        })}
      </svg>
    </div>
  );
}

function PlayheadLine({ playhead, barPx, height }: { playhead: Live<number>; barPx: number; height: number }) {
  const bar = useLive(playhead);
  return <div className="sx-playhead" style={{ transform: `translateX(${bar * barPx}px)`, left: 0, top: 0, height }} />;
}

type MenuItem = { label: string; shortcut?: string; danger?: boolean; separator?: boolean; run: () => void };

/** Small popup menu; closes on click outside, Escape, or after running an item. */
function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => { if (!isDialogOpen() && e.key === "Escape") onClose(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);
  return (
    <div className="sx-menu" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()}>
      {items.map((it, i) => it.separator ? <div key={`sep${i}`} className="sx-menu-sep" /> : (
        <button key={it.label} className={`sx-menu-item ${it.danger ? "danger" : ""}`} onClick={() => { it.run(); onClose(); }}>
          <span>{it.label}</span>
          {it.shortcut && <span className="sx-menu-shortcut">{it.shortcut}</span>}
        </button>
      ))}
    </div>
  );
}

export const ZOOM_MIN = 24;
export const ZOOM_MAX = 400;
export const clampZoom = (px: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, px)));

export function TrackHeader({ track, source, selected, dimmed, dispatch, onMenu, renaming, onRename, onStartRename, armed, onArm, badge }: {
  track: Track; source: string; selected: boolean; dimmed: boolean; dispatch: (a: Action) => void; onMenu: (x: number, y: number) => void;
  renaming: boolean; onRename: (name: string | null) => void; onStartRename: () => void;
  armed: boolean; onArm: (extend: boolean) => void; badge?: TrackBadge | null;
}) {
  return (
    <div
      className={`sx-track-header ${selected ? "selected" : ""}`}
      style={{ opacity: dimmed ? 0.55 : 1 }}
      onPointerDown={() => dispatch({ type: "selectTrack", trackId: track.id })}
      onContextMenu={(e) => { e.preventDefault(); dispatch({ type: "selectTrack", trackId: track.id }); onMenu(e.clientX, e.clientY); }}
    >
      <div className="sx-track-color" style={{ background: track.color }} />
      <div className="sx-track-icon">{track.kind === "synth" ? <IconSynth /> : <IconDrum />}</div>
      {badge && <span className="sx-track-badge" role="img" aria-label={badge.title} title={badge.title}>!</span>}
      {renaming ? (
        <input
          className="sx-track-name-input"
          defaultValue={track.name}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") onRename(e.currentTarget.value);
            if (e.key === "Escape") { e.currentTarget.value = track.name; onRename(null); } // blur then sees no change
          }}
          onBlur={(e) => onRename(e.currentTarget.value)}
        />
      ) : (
        <div
          className="sx-track-name"
          title={`${source} · double-click to rename`}
          onDoubleClick={onStartRename}
        >{track.name}</div>
      )}
      <div className="sx-ms">
        <button
          className={`r ${armed ? "on" : ""}`}
          title="Record-arm: Record puts the take on every armed track (Shift-click adds this one)"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => onArm(e.shiftKey)}
        >R</button>
        <button
          className={`m ${track.mute ? "on" : ""}`}
          title="Mute"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => dispatch({ type: "updateTrack", trackId: track.id, patch: { mute: !track.mute } })}
        >M</button>
        <button
          className={`s ${track.solo ? "on" : ""}`}
          title="Solo"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => dispatch({ type: "updateTrack", trackId: track.id, patch: { solo: !track.solo } })}
        >S</button>
      </div>
    </div>
  );
}

const RegionBlock = memo(function RegionBlock({
  region, track, barPx, beatsPerBar, selected, muted, offsetX, offsetY, lengthOverride, ghost, leaveCopy, onPointerDown, onDoubleClick, onContextMenu,
}: {
  region: Region; track: Track; barPx: number; beatsPerBar: number; selected: boolean; muted: boolean;
  offsetX: number; offsetY: number; lengthOverride?: number; ghost: boolean; leaveCopy: boolean;
  onPointerDown: (e: React.PointerEvent, r: Region) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent, r: Region) => void;
}) {
  const lengthBars = lengthOverride ?? region.lengthBars;
  const w = lengthBars * barPx;
  const style = { left: region.startBar * barPx, width: w, ["--rc" as string]: track.color };
  const preview = (
    <>
      <div className="sx-region-title">{region.name}</div>
      {region.code
        ? <CodeGhostPreview region={region} track={track} beatsPerBar={beatsPerBar} lengthBars={lengthBars} widthPx={w} />
        : <PatternPreview pattern={region.pattern} kind={track.kind} lengthBars={lengthBars} offsetBars={region.patternOffset ?? 0} widthPx={w} />}
    </>
  );
  return (
    <>
      {leaveCopy && <div className="sx-region" style={style}>{preview}</div>}
      <div
        className={`sx-region ${selected ? "selected" : ""} ${muted ? "muted" : ""} ${ghost ? "dragging" : ""}`}
        style={{ ...style, transform: offsetX || offsetY ? `translate(${offsetX}px, ${offsetY}px)` : undefined }}
        onPointerDown={(e) => onPointerDown(e, region)}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => onContextMenu(e, region)}
      >
        {preview}
        <div className="sx-region-resize" />
      </div>
    </>
  );
});

/** Mini preview of the pattern repeated across the region (SVG, scales with width). */
function PatternPreview({ pattern, kind, lengthBars, offsetBars, widthPx }: {
  pattern: Pattern; kind: Track["kind"]; lengthBars: number; offsetBars: number; widthPx: number;
}) {
  const H = 34;
  const stepsPerBar = pattern.steps / pattern.bars;
  const stepW = barToPx(1) / stepsPerBar;
  function barToPx(b: number) { return (b / lengthBars) * widthPx; }
  const offStep = offsetBars * stepsPerBar;
  const totalSteps = lengthBars * stepsPerBar;
  const firstRep = Math.floor(offStep / pattern.steps);
  const lastRep = Math.ceil((offStep + totalSteps) / pattern.steps);
  const items: ReactElement[] = [];

  if (kind === "synth" && pattern.notes.length > 0) {
    const lo = Math.min(...pattern.notes.map((n) => n.note));
    const hi = Math.max(...pattern.notes.map((n) => n.note));
    const span = Math.max(12, hi - lo + 1);
    for (let r = firstRep; r < lastRep; r++) {
      for (const n of pattern.notes) {
        const x = (r * pattern.steps + n.step - offStep) * stepW;
        if (x < 0 || x >= widthPx) continue;
        const y = H - 3 - ((n.note - lo) / span) * (H - 6);
        items.push(<rect key={`${r}-${n.id}`} x={x} y={y - 2} width={Math.max(2, n.duration * stepW - 1)} height={3} rx={1} />);
      }
    }
  } else if (kind === "sample") {
    for (let r = firstRep; r < lastRep; r++) {
      pattern.activeSteps.forEach((on, s) => {
        if (!on) return;
        const x = (r * pattern.steps + s - offStep) * stepW;
        if (x >= 0 && x < widthPx) items.push(<rect key={`${r}-${s}`} x={x} y={8} width={Math.max(2, stepW * 0.6)} height={H - 16} rx={1} />);
      });
    }
  }

  return (
    <svg className="sx-region-preview" width={widthPx} height={H} viewBox={`0 0 ${widthPx} ${H}`} preserveAspectRatio="none">
      {items}
    </svg>
  );
}
