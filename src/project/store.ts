// Project state: reducer with undo/redo. UI selection lives alongside but isn't undoable.

import { useCallback, useReducer } from "react";
import { makeDemoProject } from "./demo";
import { makeEmptyProject } from "./projectFile";
import { parse } from "../code/parser";
import { applyConversion, conversionBasis, type ToNotes } from "../code/toNotes";
import { overlapsTake, placeTake, type RecMode, type Take } from "./takes";
import { emptyPattern, newId, TRACK_COLORS, type Pattern, type Project, type Region, type SampleMeta, type Track } from "./types";

export type Selection = { trackId: string | null; regionIds: string[] };

export type StoreState = {
  project: Project;
  selection: Selection;
  undo: Project[];
  redo: Project[];
};

export type Action =
  // transport / song
  | { type: "setBpm"; bpm: number }
  | { type: "setCycle"; on?: boolean; startBar?: number; endBar?: number }
  // selection (not undoable)
  | { type: "selectTrack"; trackId: string }
  | { type: "selectRegions"; regionIds: string[]; trackId?: string }
  // tracks
  | { type: "addTrack"; track: Partial<Track> & Pick<Track, "name" | "kind">; region?: { startBar: number; lengthBars: number; pattern: Pattern; name?: string } }
  | { type: "updateTrack"; trackId: string; patch: Partial<Track>; undoable?: boolean }
  // An imported sample's name, kept with the song (not undoable: the track drop that needs it is the undo step).
  | { type: "setSampleMeta"; id: string; meta: SampleMeta }
  // The library renamed an imported sample: the open song shows the new name (undoable).
  | { type: "renameSample"; id: string; name: string; fileName: string }
  // A missing sample is located: every track that plays `from` plays `to` now (one undo step).
  | { type: "relinkSample"; from: string; to: string; name: string; fileName: string }
  | { type: "deleteTrack"; trackId: string }
  | { type: "duplicateTrack"; trackId: string }
  // regions
  | { type: "addRegion"; trackId: string; startBar: number; lengthBars: number; pattern?: Pattern; name?: string }
  | { type: "moveRegions"; regionIds: string[]; deltaBars: number; trackDelta?: number; copy?: boolean }
  | { type: "resizeRegion"; regionId: string; lengthBars: number }
  | { type: "splitRegions"; regionIds: string[]; atBar: number }
  | { type: "duplicateRegions"; regionIds: string[] }
  | { type: "deleteRegions"; regionIds: string[] }
  | { type: "updatePattern"; regionId: string; pattern: Pattern }
  // code regions (the code editor)
  | { type: "setCode"; regionId: string; source: string }
  // The conversion is computed by the caller (it needs the random table); one action is one undo step.
  | { type: "convertCodeToNotes"; regionId: string; conversion: Extract<ToNotes, { ok: true }> }
  | { type: "setCodeSeed"; regionId: string; seed: number }
  | { type: "addCodeRegion"; trackId: string; startBar: number; lengthBars: number; source: string; seed: number }
  /** One take per track, all placed in one undoable edit. */
  | { type: "recordTakes"; takes: { trackId: string; take: Take }[]; mode: RecMode }
  | { type: "importTracks"; tracks: Track[]; regions: Region[]; bpm?: number | null; timeSignature?: [number, number] | null }
  // song name (follows the file name; not an undoable edit)
  | { type: "setName"; name: string }
  // mixer
  | { type: "setMasterDb"; db: number; undoable?: boolean }
  | { type: "setMasterPan"; pan: number; undoable?: boolean }
  // history
  | { type: "checkpoint" }      // push an undo step now (start of a fader/knob drag)
  | { type: "undo" }
  | { type: "redo" }
  | { type: "load"; project: Project };

const MAX_UNDO = 100;

/** Whether `source` parses. The last source that did is the one that plays. */
function parses(source: string): boolean {
  try {
    parse(source);
    return true;
  } catch {
    return false;
  }
}
const MIN_REGION_BARS = 0.25;

function commit(state: StoreState, project: Project, selection = state.selection): StoreState {
  if (project === state.project) return state;
  return {
    project,
    selection,
    undo: [...state.undo.slice(-(MAX_UNDO - 1)), state.project],
    redo: [],
  };
}

/** A new track for a take recorded over a code region: the same instrument and channel settings, named
 *  "<track> (take)". Mute and solo start off. */
function takeTrack(src: Track, index: number): Track {
  return {
    ...structuredClone(src),
    id: newId("trk"),
    name: `${src.name} (take)`,
    color: TRACK_COLORS[index % TRACK_COLORS.length],
    mute: false,
    solo: false,
    fxChain: src.fxChain.map((f) => ({ ...structuredClone(f), id: newId("fx") })),
  };
}

function mapRegions(p: Project, ids: string[], fn: (r: Region) => Region): Project {
  const set = new Set(ids);
  return { ...p, regions: p.regions.map((r) => (set.has(r.id) ? fn(r) : r)) };
}

export function reducer(state: StoreState, action: Action): StoreState {
  const p = state.project;
  switch (action.type) {
    case "setBpm":
      return commit(state, { ...p, bpm: action.bpm });

    case "setCycle":
      return commit(state, {
        ...p,
        cycle: {
          on: action.on ?? p.cycle.on,
          startBar: action.startBar ?? p.cycle.startBar,
          endBar: action.endBar ?? p.cycle.endBar,
        },
      });

    case "selectTrack":
      return { ...state, selection: { trackId: action.trackId, regionIds: [] } };

    case "selectRegions": {
      const first = p.regions.find((r) => r.id === action.regionIds[0]);
      return {
        ...state,
        selection: { trackId: action.trackId ?? first?.trackId ?? state.selection.trackId, regionIds: action.regionIds },
      };
    }

    case "addTrack": {
      const t: Track = {
        id: newId("trk"),
        color: TRACK_COLORS[p.tracks.length % TRACK_COLORS.length],
        synth: "beep", sample: "bd_haus", fxChain: [], volumeDb: -6, pan: 0,
        mute: false, solo: false, params: {}, rrandParams: {},
        ...action.track,
      };
      if (!action.region) return commit(state, { ...p, tracks: [...p.tracks, t] }, { trackId: t.id, regionIds: [] });
      const { name: regionName, ...placement } = action.region;
      const r: Region = { id: newId("rgn"), trackId: t.id, name: regionName ?? t.name, ...placement };
      return commit(state, { ...p, tracks: [...p.tracks, t], regions: [...p.regions, r] }, { trackId: t.id, regionIds: [r.id] });
    }

    case "setSampleMeta":
      return { ...state, project: { ...p, sampleMeta: { ...p.sampleMeta, [action.id]: action.meta } } };
    case "renameSample": {
      // A song keeps a name only for the samples its tracks play; a song that plays it without a stored name gets one now.
      if (!p.tracks.some((t) => t.kind === "sample" && t.sample === action.id)) return state;
      const stored = p.sampleMeta?.[action.id];
      if (stored?.name === action.name) return state;
      const meta = stored ?? { name: action.name, fileName: action.fileName };
      return commit(state, { ...p, sampleMeta: { ...p.sampleMeta, [action.id]: { ...meta, name: action.name } } });
    }
    case "relinkSample": {
      if (action.from === action.to || !p.tracks.some((t) => t.kind === "sample" && t.sample === action.from)) return state;
      const tracks = p.tracks.map((t) => (t.kind === "sample" && t.sample === action.from ? { ...t, sample: action.to } : t));
      return commit(state, { ...p, tracks, sampleMeta: { ...p.sampleMeta, [action.to]: { name: action.name, fileName: action.fileName } } });
    }
    case "updateTrack": {
      const next = { ...p, tracks: p.tracks.map((t) => (t.id === action.trackId ? { ...t, ...action.patch } : t)) };
      // Fader drags etc. can opt out of undo to avoid one entry per pixel.
      return action.undoable === false ? { ...state, project: next } : commit(state, next);
    }

    case "duplicateTrack": {
      const i = p.tracks.findIndex((t) => t.id === action.trackId);
      if (i < 0) return state;
      const src = p.tracks[i];
      const copy: Track = {
        ...structuredClone(src),
        id: newId("trk"),
        name: `${src.name} copy`,
        solo: false,
        fxChain: src.fxChain.map((f) => ({ ...structuredClone(f), id: newId("fx") })),
      };
      const regions = p.regions
        .filter((r) => r.trackId === src.id)
        .map((r) => ({ ...structuredClone(r), id: newId("rgn"), trackId: copy.id }));
      const tracks = [...p.tracks.slice(0, i + 1), copy, ...p.tracks.slice(i + 1)];
      return commit(state, { ...p, tracks, regions: [...p.regions, ...regions] }, { trackId: copy.id, regionIds: [] });
    }

    case "deleteTrack":
      return commit(
        state,
        { ...p, tracks: p.tracks.filter((t) => t.id !== action.trackId), regions: p.regions.filter((r) => r.trackId !== action.trackId) },
        { trackId: null, regionIds: [] },
      );

    case "addRegion": {
      const r: Region = {
        id: newId("rgn"),
        trackId: action.trackId,
        name: action.name ?? p.tracks.find((t) => t.id === action.trackId)?.name ?? "Region",
        startBar: action.startBar,
        lengthBars: action.lengthBars,
        pattern: action.pattern ?? emptyPattern(1),
      };
      return commit(state, { ...p, regions: [...p.regions, r] }, { trackId: r.trackId, regionIds: [r.id] });
    }

    case "moveRegions": {
      const td = action.trackDelta ?? 0;
      if (action.deltaBars === 0 && td === 0 && !action.copy) return state;
      const idx = new Map(p.tracks.map((t, i) => [t.id, i]));
      const set = new Set(action.regionIds);
      const moved = (r: Region): Region => {
        const from = idx.get(r.trackId) ?? 0;
        const target = p.tracks[Math.min(p.tracks.length - 1, Math.max(0, from + td))];
        // Only land on a track of the same kind (synth notes vs sample steps).
        const trackId = target && target.kind === p.tracks[from]?.kind ? target.id : r.trackId;
        return { ...r, startBar: Math.max(0, r.startBar + action.deltaBars), trackId };
      };
      if (action.copy) {
        const copies = p.regions.filter((r) => set.has(r.id)).map((r) => ({ ...moved(structuredClone(r)), id: newId("rgn") }));
        return commit(state, { ...p, regions: [...p.regions, ...copies] }, { ...state.selection, regionIds: copies.map((c) => c.id) });
      }
      return commit(state, { ...p, regions: p.regions.map((r) => (set.has(r.id) ? moved(r) : r)) });
    }

    case "resizeRegion":
      return commit(state, mapRegions(p, [action.regionId], (r) => ({ ...r, lengthBars: Math.max(MIN_REGION_BARS, action.lengthBars) })));

    case "splitRegions": {
      const newSel: string[] = [];
      let changed = false;
      const regions = p.regions.flatMap((r) => {
        if (!action.regionIds.includes(r.id)) return [r];
        const cut = action.atBar - r.startBar;
        if (cut < MIN_REGION_BARS || r.lengthBars - cut < MIN_REGION_BARS) return [r];
        changed = true;
        const left: Region = { ...r, lengthBars: cut };
        // A code region's right half keeps the code and seed, and continues from the cut (its offset
        // counts from the original start, so splitting again adds up). Other regions keep the pattern phase.
        const right: Region = r.code
          ? { ...structuredClone(r), id: newId("rgn"), startBar: action.atBar, lengthBars: r.lengthBars - cut,
              code: { ...r.code, offsetBars: (r.code.offsetBars ?? 0) + cut } }
          : { ...structuredClone(r), id: newId("rgn"), startBar: action.atBar, lengthBars: r.lengthBars - cut,
              patternOffset: (r.patternOffset ?? 0) + cut };
        newSel.push(right.id);
        return [left, right];
      });
      if (!changed) return state;
      return commit(state, { ...p, regions }, { ...state.selection, regionIds: newSel });
    }

    case "duplicateRegions": {
      const src = p.regions.filter((r) => action.regionIds.includes(r.id));
      if (src.length === 0) return state;
      const end = Math.max(...src.map((r) => r.startBar + r.lengthBars));
      const start = Math.min(...src.map((r) => r.startBar));
      const copies = src.map((r) => ({ ...structuredClone(r), id: newId("rgn"), startBar: r.startBar + (end - start) }));
      return commit(state, { ...p, regions: [...p.regions, ...copies] }, { ...state.selection, regionIds: copies.map((c) => c.id) });
    }

    case "deleteRegions":
      if (action.regionIds.length === 0) return state;
      return commit(
        state,
        { ...p, regions: p.regions.filter((r) => !action.regionIds.includes(r.id)) },
        { ...state.selection, regionIds: [] },
      );

    case "updatePattern":
      // A code region's notes come from its code: the piano roll may change its length (the pass), never its notes.
      return commit(state, mapRegions(p, [action.regionId], (r) =>
        r.code ? { ...r, pattern: { ...action.pattern, notes: [] } } : { ...r, pattern: action.pattern }));

    case "convertCodeToNotes": {
      const r = p.regions.find((x) => x.id === action.regionId);
      const t = r?.code ? p.tracks.find((x) => x.id === r.trackId) : undefined;
      // Worked out from another project (an undo since the dialog opened, say): nothing is applied.
      if (!r || !t || action.conversion.basis !== conversionBasis(p, r, t)) return state;
      const color = (i: number) => TRACK_COLORS[i % TRACK_COLORS.length];
      return commit(state, applyConversion(p, r, t, action.conversion, newId, color));
    }

    case "setCode": {
      const r = p.regions.find((x) => x.id === action.regionId);
      if (!r?.code || r.code.source === action.source) return state;
      return commit(state, mapRegions(p, [action.regionId], (x) => ({
        ...x,
        code: { ...x.code!, source: action.source, valid: parses(action.source) ? action.source : x.code!.valid },
      })));
    }

    case "setCodeSeed":
      return commit(state, mapRegions(p, [action.regionId], (x) => (x.code ? { ...x, code: { ...x.code, seed: action.seed } } : x)));

    case "addCodeRegion": {
      const t = p.tracks.find((x) => x.id === action.trackId);
      if (!t || t.kind !== "synth") return state;
      const r: Region = {
        id: newId("rgn"), trackId: action.trackId, name: "Code", startBar: action.startBar, lengthBars: action.lengthBars,
        pattern: emptyPattern(1),
        code: { source: action.source, valid: parses(action.source) ? action.source : null, seed: action.seed },
      };
      return commit(state, { ...p, regions: [...p.regions, r] }, { trackId: r.trackId, regionIds: [r.id] });
    }

    case "setMasterDb": {
      const next = { ...p, masterDb: action.db };
      return action.undoable === false ? { ...state, project: next } : commit(state, next);
    }

    case "setMasterPan": {
      const next = { ...p, masterPan: action.pan };
      return action.undoable === false ? { ...state, project: next } : commit(state, next);
    }

    case "checkpoint":
      return { ...state, undo: [...state.undo.slice(-(MAX_UNDO - 1)), p], redo: [] };

    case "recordTakes": {
      let regions = p.regions;
      let tracks = p.tracks;
      const added: string[] = [];
      let first: string | null = null;
      const takeTracks = new Map<string, string>();   // a track's take track, made once per action
      for (const { trackId, take } of action.takes) {
        let target = takeTracks.get(trackId) ?? trackId;
        // A take over a code region never touches the region: the take goes whole to a new track.
        const overCode = regions.some((r) => r.trackId === trackId && r.code !== undefined && overlapsTake(r, take));
        const src = tracks.find((t) => t.id === trackId);
        if (overCode && src && !takeTracks.has(trackId)) {
          const copy = takeTrack(src, tracks.length);
          tracks = [...tracks.slice(0, tracks.indexOf(src) + 1), copy, ...tracks.slice(tracks.indexOf(src) + 1)];
          takeTracks.set(trackId, copy.id);
          target = copy.id;
        }
        const { remove, add } = placeTake(regions, target, take, action.mode);
        regions = [...regions.filter((r) => !remove.includes(r.id)), add];
        added.push(add.id);
        first ??= target;
      }
      return commit(state, { ...p, tracks, regions }, { trackId: first, regionIds: added });
    }

    case "importTracks": {
      if (!action.tracks.length) return state;
      const next: Project = {
        ...p,
        ...(action.bpm ? { bpm: action.bpm } : {}),
        ...(action.timeSignature ? { timeSignature: action.timeSignature } : {}),
        tracks: [...p.tracks, ...action.tracks],
        regions: [...p.regions, ...action.regions],
        lengthBars: Math.max(p.lengthBars, Math.ceil(Math.max(0, ...action.regions.map((r) => r.startBar + r.lengthBars)) / 8) * 8),
      };
      return commit(state, next, { trackId: action.tracks[0].id, regionIds: action.regions.map((r) => r.id) });
    }

    case "setName":
      return p.name === action.name ? state : { ...state, project: { ...p, name: action.name } };

    case "undo": {
      const prev = state.undo[state.undo.length - 1];
      if (!prev) return state;
      return { ...state, project: prev, undo: state.undo.slice(0, -1), redo: [...state.redo, p] };
    }

    case "redo": {
      const next = state.redo[state.redo.length - 1];
      if (!next) return state;
      return { ...state, project: next, redo: state.redo.slice(0, -1), undo: [...state.undo, p] };
    }

    case "load":
      return { project: action.project, selection: { trackId: action.project.tracks[0]?.id ?? null, regionIds: [] }, undo: [], redo: [] };
  }
}

/** Set by the first launch: a later launch never starts from the demo (it starts empty until the launch decides). */
export const LAUNCHED_KEY = "sx-launched";

/** The state a launch starts from: the demo on the first launch, an empty song after that. */
export function initialState(): StoreState {
  let returning = false;
  try { returning = localStorage.getItem(LAUNCHED_KEY) !== null; } catch { /* ignore */ }
  const project = returning ? makeEmptyProject() : makeDemoProject();
  return { project, selection: { trackId: project.tracks[0]?.id ?? null, regionIds: [] }, undo: [], redo: [] };
}

export function useProjectStore() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const canUndo = state.undo.length > 0;
  const canRedo = state.redo.length > 0;
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  return { state, dispatch, canUndo, canRedo, undo, redo };
}
