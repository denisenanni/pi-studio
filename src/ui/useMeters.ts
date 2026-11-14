// Live levels from scsynth's amp monitors (/sonic-pi/amp [node, bus, left, right]).
// Track meters read the track bus pre-fader, so we multiply by the strip's current amp.

import { useEffect } from "react";
import { createLive, useLive } from "./live";
import { onOsc } from "../engine/client";
import { meterOwner, stripAmp } from "../engine/mixer";

const FALL_PER_FRAME = 0.035; // meter fall-off (fraction of full scale per frame)

/** Linear amplitude → 0…1 meter position on a -60…+6 dB scale. */
export function ampToMeter(a: number): number {
  if (a <= 0.001) return 0;
  return Math.max(0, Math.min(1, (20 * Math.log10(a) + 60) / 66));
}

/** Current meter positions (0…1) by track id, plus "main". */
const levels = createLive<Record<string, number>>({});

/** Read one meter — only the component using it re-renders. */
export function useMeter(id: string): number {
  return useLive(levels, (m) => m[id] ?? 0);
}

/** Run once (in the app shell): listens to scsynth's monitors and animates the meters. */
export function useMeterEngine(): void {
  useEffect(() => {
    let peaks: Record<string, number> = {};
    const off = onOsc((m) => {
      if (m.address !== "/sonic-pi/amp") return;
      const [node, , l, r] = m.args as number[];
      const owner = meterOwner(node);
      if (!owner) return;
      const peak = Math.max(l, r) * (owner === "main" ? 1 : stripAmp(owner));
      peaks[owner] = Math.max(peaks[owner] ?? 0, ampToMeter(peak));
    });

    let raf = 0;
    const loop = () => {
      const shown = levels.get();
      const next: Record<string, number> = {};
      let changed = false;
      for (const k of new Set([...Object.keys(shown), ...Object.keys(peaks)])) {
        const v = Math.max(peaks[k] ?? 0, (shown[k] ?? 0) - FALL_PER_FRAME);
        next[k] = v < 0.005 ? 0 : v;
        if (Math.abs(next[k] - (shown[k] ?? 0)) > 0.002) changed = true;
      }
      peaks = {};
      if (changed) levels.set(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { off(); cancelAnimationFrame(raf); };
  }, []);
}
