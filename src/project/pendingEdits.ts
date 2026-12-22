// Edits still on their way to the project: the code editor sends its text after a short pause. Anything
// that reads the project for a save, play, bounce or export flushes them first, so it sees what is typed.

const flushes = new Set<() => void>();

/** Register a flush; returns the function that unregisters it. */
export function registerPendingEdit(flush: () => void): () => void {
  flushes.add(flush);
  return () => { flushes.delete(flush); };
}

/** Send every pending edit now. One flush that throws does not stop the others. */
export function flushPendingEdits(): void {
  for (const flush of [...flushes]) {
    try {
      flush();
    } catch (err) {
      console.error("[pending edit]", err);
    }
  }
}
