// Tiny pub/sub for dragging library items into the arrangement. Pointer-based (not HTML5 DnD),
// which behaves the same in every webview Tauri uses.

import type { Outcome } from "./trackDropTarget";

/** `fileName` is set for an imported sample: the song keeps it with the sample's name. */
export type LibraryItem = { kind: "synth" | "sample" | "fx"; name: string; label: string; fileName?: string };
/** `landing`: a drop whose place was decided when it was released (a file, imported after that). */
export type LibraryDragEvent = { phase: "move" | "drop" | "cancel"; item: LibraryItem; clientX: number; clientY: number; landing?: Outcome };

/** Where a drop of this kind would land at a point, right now. Tracks registers it while mounted. */
export type DropAim = (x: number, y: number, kind: LibraryItem["kind"]) => Outcome | null;
let aimer: DropAim | null = null;
export function setDropAim(fn: DropAim | null) { aimer = fn; }
export function aimDrop(x: number, y: number, kind: LibraryItem["kind"]): Outcome | null {
  return aimer ? aimer(x, y, kind) : null;
}

const listeners = new Set<(e: LibraryDragEvent) => void>();

export function onLibraryDrag(cb: (e: LibraryDragEvent) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function emitLibraryDrag(e: LibraryDragEvent) {
  for (const cb of listeners) cb(e);
}
