// What a library item becomes when dropped on empty space in the arrangement: a new track plus a
// starter region, so there's something to hear (and edit) straight away.

import { SYNTHS } from "../data/synths";
import { getSample } from "../engine/client";
import { librarySamples } from "../engine/libraryApi";
import { changeSynth } from "./synthParams";
import type { Action } from "./store";
import { emptyPattern, isUserSample, newId, type Pattern, type Project, type Track } from "./types";

const ROOTS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** A new track for a library item. An imported sample is named by its label (its library name), not its id. */
export function trackFromLibrary(kind: "synth" | "sample", name: string, label: string = name): Partial<Track> & Pick<Track, "name" | "kind"> {
  if (kind === "synth") {
    const synthLabel = SYNTHS.find((s) => s.name === name)?.label ?? name;
    return { name: synthLabel, kind: "synth", synth: name };
  }
  return { name: label, kind: "sample", sample: name };
}

/** The frames and rate of a sample: from the engine once it is loaded, else from the library's record of the file. */
function sampleFrames(name: string): { frames: number; sample_rate: number } | undefined {
  const loaded = getSample(name);
  if (loaded) return loaded;
  const rec = isUserSample(name) ? librarySamples().find((s) => s.id === name)?.facts : null;
  return rec ? { frames: rec.frames, sample_rate: rec.sample_rate } : undefined;
}

/**
 * What dropping a Library item does to the song: an imported sample's name is stored with the song first, then the
 * track is either added (at the bar, on empty space) or its sample is replaced.
 */
export function libraryDropActions(
  item: { kind: "synth" | "sample"; name: string; label: string; fileName?: string },
  target: { track: Track | null; bar: number },
  project: Project,
): Action[] {
  const acts: Action[] = [];
  if (item.kind === "sample" && isUserSample(item.name)) {
    acts.push({ type: "setSampleMeta", id: item.name, meta: { name: item.label, fileName: item.fileName ?? "" } });
  }
  if (target.track) {
    acts.push({ type: "updateTrack", trackId: target.track.id, patch: swapInstrument(target.track, item.kind, item.name) });
    acts.push({ type: "selectTrack", trackId: target.track.id });
  } else {
    acts.push({
      type: "addTrack",
      track: trackFromLibrary(item.kind, item.name, item.label),
      region: starterRegion(item.kind, item.name, project, target.bar),
    });
  }
  return acts;
}

/** Starter region: synths get one held root note per bar; one-shots hit every beat; loops play once per their length. */
export function starterRegion(kind: "synth" | "sample", name: string, project: Project, startBar: number):
  { startBar: number; lengthBars: number; pattern: Pattern } {
  const beats = project.timeSignature[0];
  const spb = 16;
  const stepsPerBeat = spb / beats;

  if (kind === "synth") {
    const rootIdx = Math.max(0, ROOTS.indexOf(project.key.root.replace("♯", "#")));
    const pattern: Pattern = {
      ...emptyPattern(1, spb),
      notes: [{ id: newId("n"), step: 0, note: 60 + rootIdx, duration: spb / 2, velocity: 0.8, params: {}, rrandParams: {} }],
    };
    return { startBar, lengthBars: 4, pattern };
  }

  const info = sampleFrames(name);
  const barSec = (beats * 60) / project.bpm;
  const durSec = info ? info.frames / info.sample_rate : 0;
  if (durSec > barSec * 0.75) {
    // A loop or long sound: trigger once, region as long as the sample (whole bars).
    const bars = Math.min(16, Math.max(1, Math.round(durSec / barSec)));
    const pattern = emptyPattern(bars, spb);
    pattern.activeSteps[0] = true;
    return { startBar, lengthBars: Math.max(bars, 4), pattern }; // stretched to `bars` exactly when stretch is on
  }
  const pattern = emptyPattern(1, spb);
  for (let b = 0; b < beats; b++) pattern.activeSteps[b * stepsPerBeat] = true;
  return { startBar, lengthBars: 4, pattern };
}

/** Patch for dropping a Library instrument onto an existing track of the same kind. */
export function swapInstrument(track: Track, kind: "synth" | "sample", name: string): Partial<Track> {
  return kind === "synth" ? changeSynth(track, name) : { sample: name };
}
