// The "convert to notes" dialog's words, from the conversion's result (src/code/toNotes.ts).
import type { ToNotes } from "../code/toNotes";
import type { Region, Track } from "../project/types";

export function convertDialog(c: ToNotes, region: Region, track: Track): { refused: boolean; lines: string[] } {
  if (!c.ok) return { refused: true, lines: [`${region.name} cannot become notes:`, ...c.refusals] };
  const count = `${c.notes.length} note${c.notes.length === 1 ? "" : "s"} over ${c.bars} bar${c.bars === 1 ? "" : "s"}`;
  const lines = [`${region.name} becomes ${count}. Its code is removed; one undo brings it back.`];
  if (c.switchSynth) lines.push(`The track's synth changes from ${track.synth} to ${c.synth}.`);
  for (const k of c.overridden) {
    lines.push(`The track's stored ${k} (${track.params[k]}) no longer changes these notes: each note stores its own value.`);
  }
  return { refused: false, lines };
}
