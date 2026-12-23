// The "convert to notes" dialog's words, from the conversion's result (src/code/toNotes.ts).
import { capList, groupNotices } from "../project/noticeList";
import type { ToNotes } from "../code/toNotes";
import type { Region, Track } from "../project/types";

export function convertDialog(c: ToNotes, region: Region, track: Track): { refused: boolean; title: string; body: string; list: string[] } {
  if (!c.ok) {
    return { refused: true, title: "Convert to notes", body: `${region.name} cannot become notes.`, list: capList(groupNotices(c.refusals)) };
  }
  const total = c.parts.reduce((n, part) => n + part.notes.length, 0);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const body = `${region.name} becomes ${plural(total, "note")} over ${plural(c.bars, "bar")}. The code is removed. Undo brings it back.`;
  const list: string[] = [];
  if (c.placement === "switch") {
    list.push(`The track's synth changes from ${track.synth} to ${c.parts[0].synth}.`);
    if (c.removed.length) list.push(`Removed from the track: ${c.removed.join(", ")} (${c.parts[0].synth} has no such ${c.removed.length === 1 ? "knob" : "knobs"}).`);
  }
  if (c.placement === "newTracks") {
    const own = c.parts.find((x) => x.onTrack);
    if (own) list.push(`${own.synth} notes stay on this track.`);
    for (const part of c.parts.filter((x) => !x.onTrack)) list.push(`${part.synth} notes go to a new track: ${part.name}.`);
    list.push("New tracks copy this track's fader, pan, effects, mute and solo, but no knobs.");
  }
  for (const k of c.overridden) list.push(`Stored ${k} (${track.params[k]}) no longer changes these notes: each note stores its own value.`);
  for (const k of c.overriddenRandom) list.push(`The random ${k} no longer changes these notes: each note pins its own value.`);
  return { refused: false, title: "Convert to notes?", body, list: capList(list) };
}
