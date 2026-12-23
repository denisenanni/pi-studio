// Sonic Pi 4.6.0's theory functions for code regions. Paths cited here are under
// app/server/ruby/lib/sonicpi/. The note, scale and chord tables are Sonic Pi's (MIT, see NOTICE).

/** note.rb NOTES_TO_INTERVALS, keys lower-cased (lookup downcases the name). */
const INTERVALS: Record<string, number> = {
  cf: -1, cb: -1, c: 0, cs: 1, df: 1, db: 1, d: 2, eb: 3, ef: 3, ds: 3, e: 4, fb: 4, ff: 4,
  f: 5, es: 5, fs: 6, gb: 6, gf: 6, g: 7, gs: 8, ab: 8, af: 8, a: 9, bb: 10, bf: 10, as: 10, b: 11, bs: 12,
};

/** A note name (`c`, `Eb3`, `fs-1`) to MIDI, or null when it is not one: note.rb MIDI_NOTE_RE and
 *  Note#initialize. The octave defaults to 4, so `c` is 60. */
export function noteFromName(name: string): number | null {
  const m = /^([a-gA-G][sSbBfF]?)(-?[0-9]*)$/.exec(name);
  if (!m) return null;
  const interval = INTERVALS[m[1].toLowerCase()];
  if (interval === undefined) return null;
  const octave = m[2] === "" ? 4 : Number(m[2]) || 0;   // Ruby: "-".to_i is 0
  return octave * 12 + interval + 12;
}

/** The message for a `#` note name, with the `s` spelling to write instead. */
export function sharpMessage(letter: string, octave: string): string {
  return `Sonic Pi writes sharps with s, not #: write :${letter}s${octave}`;
}
