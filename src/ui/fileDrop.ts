// Files dragged in from Finder. Tauri reports them (with physical pixel positions); this turns each one into the
// same events the Library drags use, so the Tracks drop rules apply unchanged: the Library imports the file, and
// the Tracks lanes place it. While a file is over a zone, the zone says where it will land.

import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { LibrarySample } from "../engine/libraryApi";
import { aimDrop, emitLibraryDrag, type LibraryItem } from "./libraryDrag";
import { WHERE_TO_DROP, type Outcome } from "./trackDropTarget";
import { baseName, importErrorText } from "../project/importText";

export type DropZone = "library" | "tracks";
export type FileDragEvent = { phase: "enter" | "over" | "leave" | "drop"; paths: string[]; x: number; y: number };
type RawDrag = { type: string; paths?: string[]; position?: { x: number; y: number } };

/**
 * A Tauri drag event as CSS pixels. Tauri labels the position physical, but on macOS it is what wry computes from
 * the webview's frame: points (the same as CSS pixels at any scale), with Y counted from the webview's top. Dividing
 * by the device pixel ratio moved every drop toward the top-left corner (recorded 2026-12-27 at scale 2).
 */
export function dragEventOf(raw: RawDrag): FileDragEvent {
  const phase = raw.type as FileDragEvent["phase"];
  return {
    phase,
    paths: raw.paths ?? [],
    x: raw.position?.x ?? 0,
    y: raw.position?.y ?? 0,
  };
}

/** The drop zone under a CSS point, or null. Zones mark themselves with `data-drop-zone`. */
export function dropZoneAt(x: number, y: number, doc: Document = document): DropZone | null {
  const el = doc.elementFromPoint(x, y);
  const zone = el?.closest("[data-drop-zone]")?.getAttribute("data-drop-zone");
  return zone === "library" || zone === "tracks" ? zone : null;
}

export type FileDropDeps = {
  /** One entry per path, in order: the sample, or null for a file that did not import (its reason is reported). */
  importPaths: (paths: string[]) => Promise<(LibrarySample | null)[]>;
  /** Where a sample released at this point would land on the Tracks, read at the moment of the drop. */
  aim: (x: number, y: number) => Outcome | null;
  /** The song open now (a count that moves when another song is loaded): a drop lands only in the song it began in. */
  songNow: () => number;
  /** Puts an imported sample on the Tracks at the landing that was decided when it was released. */
  emitDrop: (item: LibraryItem, landing: Outcome) => void;
  message: (text: string, error?: boolean) => void;
};

/**
 * A file dropped on the Library imports it. On the Tracks it is imported and then placed where it was released:
 * the landing is worked out before the import starts, so a slow import or a scroll in between does not move it.
 */
export async function handleFileDrop(zone: DropZone | null, paths: string[], at: { x: number; y: number }, d: FileDropDeps): Promise<void> {
  if (zone === null) {
    d.message("Drop audio files on the Library to import them, or on the Tracks lanes to place them.", true);
    return;
  }
  if (paths.length === 0) return;
  const aim = zone === "tracks" ? d.aim(at.x, at.y) : null;
  const song = d.songNow();
  let imported: (LibrarySample | null)[];
  try {
    imported = await d.importPaths(paths);
  } catch (err) {
    d.message(importErrorText(paths[0], err), true);
    return;
  }
  if (zone === "library") return;
  if (aim === null) { d.message(WHERE_TO_DROP, true); return; }
  if ("refused" in aim) { d.message(aim.refused, true); return; }
  if (d.songNow() !== song) {
    d.message("The sample is in My samples. Nothing was placed: another song is open.");
    return;
  }
  // Only the first dropped file goes on a track: if it did not import, nothing is placed (its failure is reported).
  const first = imported[0];
  if (paths.length > 1) {
    if (first) d.message("Only the first file goes on a track; the others are in My samples.");
    else d.message("Only the first file goes on a track, and it did not import, so nothing was placed.", true);
  }
  if (!first) return;
  try {
    d.emitDrop({ kind: "sample", name: first.id, label: first.name, fileName: first.file_name }, aim);
  } catch (err) {
    d.message(`Could not place ${first.file_name || baseName(paths[0])}: ${String(err)}`, true);
  }
}

// A short line at the pointer while a file is in the air or being imported: where it can go, or "Importing…".
export type FileNote = { text: string; x: number; y: number };
let currentNote: FileNote | null = null;
let importsInFlight = 0;
const noteListeners = new Set<(n: FileNote | null) => void>();

export function setFileNote(n: FileNote | null) {
  currentNote = n;
  for (const cb of noteListeners) cb(n);
}

export function useFileNote(): FileNote | null {
  const [n, setN] = useState<FileNote | null>(currentNote);
  useEffect(() => {
    const cb = (next: FileNote | null) => setN(next);
    noteListeners.add(cb);
    return () => { noteListeners.delete(cb); };
  }, []);
  return n;
}



// Which zone the file is over right now: the Library highlights itself while a file is above it.
let currentZone: DropZone | null = null;
const zoneListeners = new Set<(z: DropZone | null) => void>();

export function fileDragZone(): DropZone | null {
  return currentZone;
}

export function useFileDragZone(): DropZone | null {
  const [z, setZ] = useState<DropZone | null>(currentZone);
  useEffect(() => {
    const cb = (next: DropZone | null) => setZ(next);
    zoneListeners.add(cb);
    return () => { zoneListeners.delete(cb); };
  }, []);
  return z;
}

export function setFileDragZone(z: DropZone | null) {
  if (z === currentZone) return;
  currentZone = z;
  for (const cb of zoneListeners) cb(z);
}

/** The hint item for a file in the air: the Tracks hint shows its name where it would land. */
function hintItem(paths: string[]): LibraryItem {
  const file = paths[0]?.split(/[\\/]/).pop() ?? "File";
  return { kind: "sample", name: "", label: file.replace(/\.[^.]+$/, "") };
}

/** Listens for files dragged in from Finder for the life of the app. The callbacks are read at each event. */
export function useFileDrop(deps: { importPaths: FileDropDeps["importPaths"]; message: FileDropDeps["message"]; songNow: FileDropDeps["songNow"] }) {
  const live = useRef(deps);
  live.current = deps;
  useEffect(() => {
    let paths: string[] = [];
    let last: DropZone | null = null;
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const e = dragEventOf(event.payload as RawDrag);
      if (e.phase === "enter") paths = e.paths;
      if (e.phase === "leave") {
        setFileDragZone(null);
        if (importsInFlight === 0) setFileNote(null);
        if (last === "tracks") emitLibraryDrag({ phase: "cancel", item: hintItem(paths), clientX: 0, clientY: 0 });
        last = null;
        return;
      }
      if (e.phase === "enter" || e.phase === "over") {
        const zone = dropZoneAt(e.x, e.y);
        setFileDragZone(zone);
        const text = zone === "library" ? "Release to import into My samples" : zone === null ? "Drop on the Library or the Tracks" : "";
        setFileNote(text ? { text, x: e.x, y: e.y } : null);
        if (zone === "tracks") emitLibraryDrag({ phase: "move", item: hintItem(paths), clientX: e.x, clientY: e.y });
        else if (last === "tracks") emitLibraryDrag({ phase: "cancel", item: hintItem(paths), clientX: e.x, clientY: e.y });
        last = zone;
        return;
      }
      // drop
      const zone = dropZoneAt(e.x, e.y);
      const dropped = e.paths.length ? e.paths : paths;
      setFileDragZone(null);
      if (last === "tracks") emitLibraryDrag({ phase: "cancel", item: hintItem(paths), clientX: e.x, clientY: e.y });
      last = null;
      const name = dropped[0]?.split(/[\\/]/).pop() ?? "file";
      const deps: FileDropDeps = {
        importPaths: (p) => live.current.importPaths(p),
        aim: (x, y) => aimDrop(x, y, "sample"),
        emitDrop: (item, landing) => emitLibraryDrag({ phase: "drop", item, clientX: 0, clientY: 0, landing }),
        message: (t, err) => live.current.message(t, err),
        songNow: () => live.current.songNow(),
      };
      if (zone === null || dropped.length === 0) {
        void handleFileDrop(zone, dropped, { x: e.x, y: e.y }, deps);
        return;
      }
      importsInFlight += 1;
      setFileNote({ text: `Importing ${name}…`, x: e.x, y: e.y });
      void handleFileDrop(zone, dropped, { x: e.x, y: e.y }, deps).finally(() => {
        // Clear the line only when the last drop is done; an earlier drop finishing must not hide a later one.
        importsInFlight -= 1;
        if (importsInFlight === 0) setFileNote(null);
      });
    });
    unlisten.catch(() => undefined);
    return () => { void unlisten.then((off) => off()).catch(() => undefined); };
  }, []);
}
