// The playback notice: one line of text the UI shows as a toast (a code region's error, or the random
// table's). Set by the transport; null when there is nothing to say. Listeners hear each change once.

type Listener = (text: string | null) => void;

let current: string | null = null;
const listeners = new Set<Listener>();

export function setPlaybackNotice(text: string | null): void {
  if (text === current) return;
  current = text;
  for (const l of listeners) {
    try {
      l(text);
    } catch (err) {
      console.error("[notice]", err);
    }
  }
}

export function subscribePlaybackNotice(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function playbackNotice(): string | null {
  return current;
}
