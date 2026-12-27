// `.pistudio` project files: versioned JSON around the in-memory Project. Small, readable, and
// every sound is a built-in Sonic Pi synth/sample referenced by name, so nothing else is needed.

import { isUserSample, newId, TRACK_COLORS, type CodeRegion, type Project, type Region, type SampleMeta, type Track } from "./types";

export const FILE_FORMAT = "pistudio";
/** The newest version this build reads. 2: code regions (`region.code`). 3: a split's `code.offsetBars`.
 *  4: `sampleMeta`, for songs that use an imported sample. Older builds refuse 4 as newer. */
export const FILE_VERSION = 4;
/** The version a song without an imported sample is saved as, so that older builds still open it. */
export const PLAIN_VERSION = 3;
export const FILE_EXT = "pistudio";

/** The extension of a file name (lowercase), or "" when it has none. A bare ".name" has no extension. */
function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Why a path can't be opened, or null when it can. Only `.pistudio` songs open. */
export function openRefusal(path: string): string | null {
  return extensionOf(path) === FILE_EXT ? null : `PiStudio only opens .${FILE_EXT} songs.`;
}

/** The path to save to: adds `.pistudio` unless the name already ends in it (any case). */
export function withSongExt(path: string): string {
  return extensionOf(path) === FILE_EXT ? path : `${path}.${FILE_EXT}`;
}

/** What to do with the song that was open last time: nothing, forget it (it can't be opened any more), or open it. */
export function launchSongAction(last: string | null): "none" | "forget" | "open" {
  if (!last) return "none";
  return openRefusal(last) ? "forget" : "open";
}

type SongFile = { format: typeof FILE_FORMAT; version: number; savedAt: string; project: Project };

/** The imported samples that sample tracks play. */
function usedUserSamples(project: Project): Set<string> {
  return new Set(project.tracks.filter((t) => t.kind === "sample" && isUserSample(t.sample)).map((t) => t.sample));
}

export function serializeProject(project: Project): string {
  const used = usedUserSamples(project);
  // `sampleMeta` is written only for the samples in use, and only when there are any: a song without one
  // is the same file as before. Its key goes last.
  const { sampleMeta: known, ...rest } = project;
  const meta = Object.fromEntries(Object.entries(known ?? {}).filter(([id]) => used.has(id)));
  const body: Project = Object.keys(meta).length ? { ...rest, sampleMeta: meta } : rest;
  const version = used.size > 0 ? FILE_VERSION : PLAIN_VERSION;
  const file: SongFile = { format: FILE_FORMAT, version, savedAt: new Date().toISOString(), project: body };
  return JSON.stringify(file, null, 2) + "\n";
}

/** A file name that stays in its folder: a plain name, not empty, not "." or "..", no separators. */
const isPlainFileName = (n: string): boolean => n !== "" && n !== "." && n !== ".." && !/[\\/]/.test(n);

/** The imported-sample entries that are well formed: a `user:` id, a name, and a plain file name. Others are dropped. */
function parseSampleMeta(v: unknown): Record<string, SampleMeta> {
  if (!isObj(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(
    (e): e is [string, SampleMeta] => isUserSample(e[0]) && isObj(e[1]) && typeof e[1].name === "string"
      && typeof e[1].fileName === "string" && isPlainFileName(e[1].fileName),
  ).map(([id, m]) => [id, { name: m.name, fileName: m.fileName }]));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
const bool = (v: unknown, d = false) => (typeof v === "boolean" ? v : d);
const numRecord = (v: unknown): Record<string, number> =>
  isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "number" && Number.isFinite(x))) as Record<string, number> : {};

/** Synth names older PiStudio versions saved that have no synthdef of that name. */
const RENAMED_SYNTHS: Record<string, string> = { bass: "bass_foundation" };
const renamedSynth = (name: string): string =>
  Object.prototype.hasOwnProperty.call(RENAMED_SYNTHS, name) ? RENAMED_SYNTHS[name] : name;

/** A code block, or null when its source is missing (the region then opens as a normal region). */
function parseCode(v: Record<string, unknown>): CodeRegion | null {
  if (typeof v.source !== "string") return null;
  const seed = typeof v.seed === "number" && Number.isSafeInteger(v.seed) && v.seed >= 0 ? v.seed : 0;
  const offset = typeof v.offsetBars === "number" && Number.isFinite(v.offsetBars) && v.offsetBars > 0 ? v.offsetBars : undefined;
  return { source: v.source, valid: typeof v.valid === "string" ? v.valid : null, seed, ...(offset !== undefined ? { offsetBars: offset } : {}) };
}

/** Parse a project file; fills defaults for anything missing so older/odd files still open.
 *  `supported` is the highest version this build reads (the app passes nothing: FILE_VERSION). */
export function parseProject(text: string, supported = FILE_VERSION): Project {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("This file isn't a PiStudio song (not valid JSON)."); }
  if (!isObj(raw) || raw.format !== FILE_FORMAT || !isObj(raw.project)) throw new Error("This file isn't a PiStudio song.");
  if (num(raw.version, 0) > supported) throw new Error("This song was saved by a newer PiStudio. Please update PiStudio to open it.");
  const p = raw.project as Record<string, unknown>;

  const tracks: Track[] = (Array.isArray(p.tracks) ? p.tracks : []).filter(isObj).map((t, i) => ({
    id: str(t.id, newId("trk")),
    name: str(t.name, `Track ${i + 1}`),
    color: str(t.color, TRACK_COLORS[i % TRACK_COLORS.length]),
    kind: t.kind === "sample" ? "sample" : "synth",
    synth: renamedSynth(str(t.synth, "beep")),
    sample: str(t.sample, "bd_haus"),
    fxChain: (Array.isArray(t.fxChain) ? t.fxChain : []).filter(isObj).map((f) => ({
      id: str(f.id, newId("fx")), fxKey: str(f.fxKey, "reverb"), params: numRecord(f.params), bypass: bool(f.bypass),
    })),
    volumeDb: num(t.volumeDb, -6),
    pan: num(t.pan, 0),
    mute: bool(t.mute),
    solo: bool(t.solo),
    params: numRecord(t.params),
    rrandParams: (isObj(t.rrandParams) ? t.rrandParams : {}) as Track["rrandParams"],
    ...(typeof t.stretch === "boolean" ? { stretch: t.stretch } : {}),
  }));
  const trackIds = new Set(tracks.map((t) => t.id));

  const regions: Region[] = (Array.isArray(p.regions) ? p.regions : []).filter(isObj)
    .filter((r) => trackIds.has(str(r.trackId, "")) && isObj(r.pattern))
    .map((r) => {
      const pat = r.pattern as Record<string, unknown>;
      const code = isObj(r.code) ? parseCode(r.code) : null;
      const steps = Math.max(1, Math.round(num(pat.steps, 16)));
      const activeSteps = Array.isArray(pat.activeSteps) ? pat.activeSteps.map(Boolean) : [];
      return {
        id: str(r.id, newId("rgn")),
        trackId: str(r.trackId, ""),
        name: str(r.name, "Region"),
        startBar: Math.max(0, num(r.startBar, 0)),
        lengthBars: Math.max(0.25, num(r.lengthBars, 1)),
        ...(typeof r.patternOffset === "number" ? { patternOffset: r.patternOffset } : {}),
        ...(code ? { code } : {}),
        pattern: {
          steps,
          bars: Math.max(1, num(pat.bars, 1)),
          notes: (Array.isArray(pat.notes) ? pat.notes : []).filter(isObj).map((n) => ({
            id: str(n.id, newId("n")), step: Math.round(num(n.step, 0)), note: num(n.note, 60),
            duration: Math.max(1, num(n.duration, 1)), velocity: num(n.velocity, 0.8),
            params: numRecord(n.params), rrandParams: (isObj(n.rrandParams) ? n.rrandParams : {}) as Region["pattern"]["notes"][number]["rrandParams"],
          })),
          activeSteps: Array.from({ length: steps }, (_, i) => !!activeSteps[i]),
          stepParams: (isObj(pat.stepParams) ? pat.stepParams : {}) as Region["pattern"]["stepParams"],
          stepRrandParams: (isObj(pat.stepRrandParams) ? pat.stepRrandParams : {}) as Region["pattern"]["stepRrandParams"],
          repeatGroups: Array.isArray(pat.repeatGroups) ? (pat.repeatGroups as Region["pattern"]["repeatGroups"]) : [],
        },
      };
    });

  const sampleMeta = parseSampleMeta(p.sampleMeta);
  const ts = Array.isArray(p.timeSignature) && p.timeSignature.length === 2 ? p.timeSignature : [4, 4];
  const cycle = isObj(p.cycle) ? p.cycle : {};
  const key = isObj(p.key) ? p.key : {};
  return {
    name: str(p.name, "Untitled"),
    bpm: Math.min(300, Math.max(20, num(p.bpm, 120))),
    timeSignature: [num(ts[0], 4), num(ts[1], 4)],
    key: { root: str(key.root, "C"), scale: str(key.scale, "major") },
    lengthBars: Math.max(8, num(p.lengthBars, 32)),
    cycle: { on: bool(cycle.on), startBar: num(cycle.startBar, 0), endBar: num(cycle.endBar, 4) },
    ...(typeof p.masterDb === "number" ? { masterDb: p.masterDb } : {}),
    ...(typeof p.masterPan === "number" ? { masterPan: p.masterPan } : {}),
    ...(Object.keys(sampleMeta).length ? { sampleMeta } : {}),
    tracks,
    regions,
  };
}

/** File ▸ New: an empty song with one synth track. */
export function makeEmptyProject(): Project {
  return {
    name: "Untitled",
    bpm: 120,
    timeSignature: [4, 4],
    key: { root: "C", scale: "major" },
    lengthBars: 32,
    cycle: { on: false, startBar: 0, endBar: 4 },
    tracks: [{
      id: newId("trk"), name: "Synth", color: TRACK_COLORS[0], kind: "synth", synth: "prophet", sample: "bd_haus",
      fxChain: [], volumeDb: -6, pan: 0, mute: false, solo: false, params: {}, rrandParams: {},
    }],
    regions: [],
  };
}

/** "/Users/me/Songs/My Song.pistudio" → "My Song". */
export function songNameFromPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "") || "Untitled";
}
