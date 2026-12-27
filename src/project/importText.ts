/** The file's name, from a path on either platform. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The text for a file that could not be imported: the file's name and the reason. */
export function importErrorText(path: string, err: unknown): string {
  return `Could not import ${baseName(path)}: ${String(err)}`;
}
