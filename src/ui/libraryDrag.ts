// Tiny pub/sub for dragging library items into the arrangement. Pointer-based (not HTML5 DnD),
// which behaves the same in every webview Tauri uses.

export type LibraryItem = { kind: "synth" | "sample" | "fx"; name: string; label: string };
export type LibraryDragEvent = { phase: "move" | "drop" | "cancel"; item: LibraryItem; clientX: number; clientY: number };

const listeners = new Set<(e: LibraryDragEvent) => void>();

export function onLibraryDrag(cb: (e: LibraryDragEvent) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function emitLibraryDrag(e: LibraryDragEvent) {
  for (const cb of listeners) cb(e);
}
