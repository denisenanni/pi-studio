// Piano-roll note edits and notices, kept pure so they can be tested without the drag.
import type { Note, Track } from "../project/types";

/** A note resized to `duration` steps, within the pattern's `steps`. A changed length drops the stored
 *  sustain (the length then fills the note, as the sequencer's envelope rule does); an unchanged one keeps it. */
export function resizedNote(n: Note, duration: number, steps: number): Note {
  const next = Math.max(1, Math.min(steps - n.step, duration));
  if (next === n.duration) return n;
  const { sustain: _dropped, ...params } = n.params;
  return { ...n, duration: next, params };
}

/** What the track's stored knobs no longer do to this note, or null when none overlap. */
export function noteNotice(n: Note, track: Track): string | null {
  const overridden = Object.keys(track.params).filter((k) => k in n.params);
  if (!overridden.length) return null;
  return overridden
    .map((k) => `The track's stored ${k} (${track.params[k]}) no longer changes this note: it stores its own value.`)
    .join(" ");
}
