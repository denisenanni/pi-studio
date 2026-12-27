/** The formats the importer takes (samples.rs EXTENSIONS): the file picker lists them too. */
export const AUDIO_EXTENSIONS = ["wav", "wave", "aif", "aiff", "flac", "mp3", "m4a"] as const;

/** The file's name, from a path on either platform. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The text for a file that could not be imported: the file's name and the reason. */
export function importErrorText(path: string, err: unknown): string {
  return `Could not import ${baseName(path)}: ${String(err)}`;
}
