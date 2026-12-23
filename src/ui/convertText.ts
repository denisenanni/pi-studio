// The "convert to notes" dialog's words, from the conversion's result (src/code/toNotes.ts).
import type { ToNotes } from "../code/toNotes";
import type { Region, Track } from "../project/types";

export function convertDialog(c: ToNotes, region: Region, track: Track): { refused: boolean; lines: string[] } {
  if (!c.ok) return { refused: true, lines: [`${region.name} cannot become notes:`, ...c.refusals] };
  const total = c.parts.reduce((n, part) => n + part.notes.length, 0);
  const count = `${total} note${total === 1 ? "" : "s"} over ${c.bars} bar${c.bars === 1 ? "" : "s"}`;
  const lines = [`${region.name} becomes ${count}. Its code is removed; one undo brings it back.`];
  if (c.placement === "newTracks") {
    const names = c.parts.map((part) => `${track.name} (${part.synth})`).join(", ");
    lines.push(`The notes go to ${c.parts.length} new track${c.parts.length === 1 ? "" : "s"}: ${names}.`);
    lines.push("Each new track copies this track's fader, pan, effects, mute and solo, and has no knobs. This track keeps its other regions.");
  }
  if (c.placement === "switch") {
    lines.push(`The track's synth changes from ${track.synth} to ${c.parts[0].synth}.`);
    if (c.removed.length) lines.push(`The track's ${c.removed.join(", ")} ${c.removed.length === 1 ? "is" : "are"} removed: ${c.parts[0].synth} has no ${c.removed.length === 1 ? "such knob" : "such knobs"}.`);
  }
  for (const k of c.overridden) {
    lines.push(`The track's stored ${k} (${track.params[k]}) no longer changes these notes: each note stores its own value.`);
  }
  for (const k of c.overriddenRandom) {
    lines.push(`The track's random ${k} no longer changes these notes: each note pins its own value.`);
  }
  return { refused: false, lines };
}
