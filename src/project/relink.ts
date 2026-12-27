// A sample a song uses that the library does not hold: missing (its file was moved, or the song came from another
// Mac). Importing the same file reconnects it by content; "Locate file…" picks a file and retargets the song to it.

import type { LibrarySample } from "../engine/libraryApi";
import type { Action } from "./store";
import { isUserSample, type Project, type Track } from "./types";

/** The file name a missing sample was saved with, or null when the track is not a missing imported sample. */
export function missingFileName(track: Track, project: Project, inLibrary: ReadonlySet<string>): string | null {
  if (track.kind !== "sample" || !isUserSample(track.sample) || inLibrary.has(track.sample)) return null;
  return project.sampleMeta?.[track.sample]?.fileName ?? "This sample";
}

/** The action that points every track playing `from` at the picked file, or null when it is the same sample. */
export function relinkAction(from: string, picked: LibrarySample): Action | null {
  if (from === picked.id) return null;
  return { type: "relinkSample", from, to: picked.id, name: picked.name, fileName: picked.file_name };
}
