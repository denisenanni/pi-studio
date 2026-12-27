// Deleting an imported sample from the library, and finding the songs that would be left silent. Pure: the app's
// dialog, engine and song reads are passed in, so the rules can be tested without them.

import { isUserSample, type Project } from "./types";

/** The song with each imported sample it plays named as the library names it now. Returns the same song when
 *  no name differs, so opening a song whose names are current is not a change. */
export function refreshSampleNames(project: Project, library: { id: string; name: string }[]): Project {
  const meta = project.sampleMeta;
  if (!meta) return project;
  let changed = false;
  const next: NonNullable<Project["sampleMeta"]> = { ...meta };
  for (const { id, name } of library) {
    const m = meta[id];
    if (m && m.name !== name) {
      next[id] = { ...m, name };
      changed = true;
    }
  }
  return changed ? { ...project, sampleMeta: next } : project;
}

export type DeleteButtons = { label: string; value: string; primary?: boolean; cancel?: boolean }[];

/** The open song's name in the warning: its file's name, or its project name while it has no file yet. */
export function openSongName(path: string | null, project: Pick<Project, "name">): string {
  if (path) return songName(path);
  return project.name || "Untitled";
}

/** Whether a song plays this sample. */
export function playsSample(project: Project, id: string): boolean {
  return project.tracks.some((t) => t.kind === "sample" && t.sample === id);
}

/** The file's name without its folder and `.pistudio`: how a recent song is named in the warning. */
export function songName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.pistudio$/i, "");
}

export type SongUsage = {
  /** Songs that play the sample: the open one (marked) and the recent ones that could be read. */
  names: string[];
  /** Whether the open song plays it (its hits have to stop first). */
  openUses: boolean;
  /** Recent songs that could not be read, so they were not checked. */
  unchecked: number;
};

/** The songs that play `id`: the open song, and each recent song that can be read. */
export async function songsUsing(
  id: string,
  open: { name: string; project: Project; path: string | null },
  recent: string[],
  read: (path: string) => Promise<Project | null>,
): Promise<SongUsage> {
  const openUses = playsSample(open.project, id);
  const names: string[] = openUses ? [`${open.name} (open)`] : [];
  let unchecked = 0;
  for (const path of recent) {
    if (path === open.path) continue; // already looked at above
    const project = await read(path).catch(() => null);
    if (!project) { unchecked++; continue; }
    if (playsSample(project, id)) names.push(songName(path));
  }
  return { names, openUses, unchecked };
}

export type DeleteDeps = {
  /** The songs that play the sample, read when the warning opens. */
  usage: () => Promise<SongUsage>;
  /** The app's dialog: resolves with the chosen button's value. */
  ask: (req: { title: string; body: string; list?: string[]; buttons: DeleteButtons }) => Promise<string>;
  /** Stops the song's playing hits (the open song plays the sample). */
  stopHits: () => void;
  /** Moves the sample's file to the Trash and frees it in the engine. Returns its name. */
  deleteSample: (id: string) => Promise<string>;
  /** Forgets the sample on the screen side (its registry entry, a preview of it). */
  forget: (id: string) => void;
  /** Reads the library again; a message when that fails. */
  refresh: () => Promise<string | null>;
  message: (text: string, error?: boolean) => void;
};

/** Warns with the songs that will be left silent, then deletes on confirmation. Returns whether it deleted. */
export async function confirmAndDelete(id: string, name: string, d: DeleteDeps): Promise<boolean> {
  if (!isUserSample(id)) throw new Error(`${id} is not an imported sample`);
  const usage = await d.usage();
  const unchecked = usage.unchecked
    ? ` ${usage.unchecked === 1 ? "One recent song" : `${usage.unchecked} recent songs`} could not be read, so ${usage.unchecked === 1 ? "it was" : "they were"} not checked.`
    : "";
  const body = usage.names.length
    ? `Delete “${name}”? Its file moves to the Trash. These songs use it and will be silent for that sample:${unchecked}`
    : `Delete “${name}”? Its file moves to the Trash. No open or recent song uses it.${unchecked}`;
  const choice = await d.ask({
    title: "Delete Sample",
    body,
    list: usage.names.length ? usage.names : undefined,
    buttons: [
      { label: "Cancel", value: "cancel", cancel: true },
      { label: "Move to Trash", value: "delete", primary: true },
    ],
  });
  if (choice !== "delete") return false;
  // The open song's hits stop before its buffer is freed (the engine frees it when the file goes).
  if (usage.openUses) d.stopHits();
  try {
    await d.deleteSample(id);
  } catch (e) {
    d.message(`Could not delete ${name}: ${e instanceof Error ? e.message : String(e)}`, true);
    return false;
  }
  d.forget(id);
  await d.refresh();
  d.message(`Deleted ${name}. Its file is in the Trash.`);
  return true;
}
