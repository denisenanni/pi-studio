// Which notes are currently held (from any MIDI input, the on-screen keyboard or musical typing).
// A live store so only the keys that change re-render.

import { useEffect } from "react";
import { createLive, useLive } from "./live";
import { onMidi } from "../engine/midi";

const held = createLive<Record<number, number>>({}); // note → how many sources hold it

/** Run once (app shell). */
export function useMidiNoteEngine(): void {
  useEffect(() => onMidi((e) => {
    if (e.kind !== "on" && e.kind !== "off") return;
    const cur = held.get();
    const n = (cur[e.note] ?? 0) + (e.kind === "on" ? 1 : -1);
    const next = { ...cur };
    if (n > 0) next[e.note] = n; else delete next[e.note];
    held.set(next);
  }), []);
}

export function useNoteHeld(note: number): boolean {
  return useLive(held, (m) => (m[note] ?? 0) > 0);
}
