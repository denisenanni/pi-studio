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

/** What the track's stored knobs and random ranges no longer do to this note, or null when none overlap. */
export function noteNotice(n: Note, track: Track): string | null {
  const knobs = Object.keys(track.params).filter((k) => k in n.params);
  const random = Object.keys(track.rrandParams).filter((k) => k in n.params);
  const lines = [
    ...knobs.map((k) => `The track's stored ${k} (${track.params[k]}) no longer changes this note: it stores its own value.`),
    ...random.map((k) => `The track's random ${k} no longer changes this note: it pins its own value.`),
  ];
  return lines.length ? lines.join(" ") : null;
}
