// The Inspector's title for the selected track: "Track · Source". When the track is named after its source
// (a new track takes its sample's or synth's name), the name is shown once.
import { findSynth } from "../data/synths";
import { sampleLabel, type Project, type Track } from "../project/types";

export function inspectorTitle(track: Track, project: Project): string {
  const source = track.kind === "synth" ? (findSynth(track.synth)?.label ?? track.synth) : sampleLabel(project, track.sample);
  return track.name === source ? track.name : `${track.name} · ${source}`;
}
