// The badge on a track header: a sample the song uses that is missing from the library, or that failed to load.
// Its tooltip names the file. Nothing is shown before the library has been read (a sample not yet listed is not
// known to be gone), nor for a bundled sample or a synth track.

import { missingFileName } from "../project/relink";
import { isUserSample, type Project, type Track } from "../project/types";

export type TrackBadge = { title: string };

export function trackBadge(track: Track, project: Project, libraryIds: ReadonlySet<string> | null, failure: string | null): TrackBadge | null {
  if (track.kind !== "sample" || !isUserSample(track.sample)) return null;
  if (libraryIds) {
    const missing = missingFileName(track, project, libraryIds);
    if (missing) return { title: `"${missing}" is missing. Locate it in the Inspector, or import the file again.` };
  }
  if (failure) {
    const file = project.sampleMeta?.[track.sample]?.fileName ?? "This sample";
    return { title: `${file} could not load: ${failure}` };
  }
  return null;
}
