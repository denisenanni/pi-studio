// The imported samples in the library (My samples): the commands, and the list the Library shows. The library
// lives in the backend; this keeps a copy of its list for the screen and tells the screen when it changes.

import { useEffect, useReducer } from "react";
import { invoke } from "@tauri-apps/api/core";

export type LibraryFacts = { channels: number; frames: number; sample_rate: number };
export type LibrarySample = { id: string; name: string; file_name: string; bytes: number; facts: LibraryFacts | null };
export type ImportReport = { entry: LibrarySample; existing: boolean; warnings: string[] };

export const listSamples = () => invoke<LibrarySample[]>("sample_list");
export const importSample = (path: string) => invoke<ImportReport>("sample_import", { path });
export const renameSample = (id: string, name: string) => invoke<void>("sample_rename", { id, name });
/** Moves the sample's folder to the Trash. Returns its name. The caller stops the playing hits first. */
export const deleteSample = (id: string) => invoke<string>("sample_delete", { id });

let current: LibrarySample[] = [];
let selected: string | null = null;
// Set once the list has been read: before that, "not in the library" means "not read yet", not "missing".
let loaded = false;
const listeners = new Set<() => void>();

function tell() {
  for (const cb of listeners) cb();
}

/** The sample an import found already in the library, shown as selected until another is picked. */
export function selectLibrarySample(id: string): void {
  selected = id;
  tell();
}

/** The library list and its selection; the screen re-renders when either changes. */
export function useLibrary(): { samples: LibrarySample[]; selected: string | null; loaded: boolean } {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeLibrary(() => bump()), []);
  return { samples: current, selected, loaded };
}

/** The last list read from the library (empty until the first refresh). */
export function librarySamples(): LibrarySample[] {
  return current;
}

export function subscribeLibrary(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Reads the library again and tells the listeners. A failed read keeps the last list and says why. */
export async function refreshLibrary(): Promise<string | null> {
  try {
    const list = await listSamples();
    if (!Array.isArray(list)) throw new Error("the library did not send its list of samples");
    current = list;
    loaded = true;
    tell();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
