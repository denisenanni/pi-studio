// Frontend side of MIDI input (src-tauri/src/engine/midi.rs). Rust reads the keyboard and plays
// it directly on scsynth; here we choose the input, say which track it plays, and receive events
// (for the indicator and for recording).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getSample, samplePlayerFor } from "./client";
import { syncMixer, trackNodes } from "./mixer";
import type { Project, Track } from "../project/types";

export type MidiDevice = { id: string; name: string; connected: boolean };
export type MidiEvent = {
  kind: "on" | "off" | "cc" | "bend";
  note: number; velocity: number; controller: number; value: number;
  unixMs: number; device: string;
};

const report = (err: unknown) => console.error("[midi]", err);

export function midiDevices(): Promise<MidiDevice[]> {
  return invoke<MidiDevice[]>("midi_devices").catch((e) => { report(e); return []; });
}

/** Listen to one input, or all of them (null). */
export function midiSelect(id: string | null) {
  invoke("midi_select", { id }).catch(report);
}

/** Make the keyboard play `tracks`: one synth per track, so a key sounds on all of them (none = silent). */
export function midiSetTarget(project: Project, tracks: Track[]) {
  if (tracks.length) syncMixer(project);
  const targets = tracks.flatMap((track) => {
    const target = liveTargetOf(project, track);
    return target ? [target] : [];
  });
  invoke("midi_set_target", { targets }).catch(report);
}

/** What the live player needs to play one track, or null if the track can't be played now. */
function liveTargetOf(project: Project, track: Track) {
  const nodes = trackNodes(track.id);
  const sample = track.kind === "sample" ? getSample(track.sample) : undefined;
  if (!nodes || !(track.kind === "synth" || sample)) return null;
  return {
    group: nodes.synthGroup,
    bus: nodes.bus,
    synthdef: sample ? samplePlayerFor(sample) : `sonic-pi-${track.synth}`,
    bufnum: sample ? sample.bufnum : null,
    params: track.params,
    bpm: project.bpm,
  };
}

export function onMidi(cb: (e: MidiEvent) => void): () => void {
  const un = listen<MidiEvent>("engine://midi", (e) => cb(e.payload));
  return () => { un.then((f) => f()); };
}

export function onMidiDevices(cb: (d: MidiDevice[]) => void): () => void {
  const un = listen<MidiDevice[]>("engine://midi-devices", (e) => cb(e.payload));
  return () => { un.then((f) => f()); };
}

/** Note on/off from the on-screen keyboard or musical typing (velocity 0 = off). */
export function midiPlay(note: number, velocity: number) {
  invoke("midi_play", { note: Math.max(0, Math.min(127, Math.round(note))), velocity: Math.max(0, Math.min(127, Math.round(velocity))) }).catch(report);
}
