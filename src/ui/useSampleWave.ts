// The decoded waveform of a sample, for the Inspector: loads it once per sample through the engine's samples folder,
// and says why when it cannot (no engine yet, an unknown name, a read or decode failure). A result for a sample the
// panel no longer shows is dropped.

import { useEffect, useReducer, useState } from "react";
import { getEngine, getSample, onEngineState } from "../engine/client";
import { loadSampleAudio, type SampleWave } from "../engine/sampleAudio";

export type WaveLoad =
  | { kind: "engine" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; wave: SampleWave };

export function useSampleWave(name: string): WaveLoad {
  // Re-runs when the engine changes state (it may boot after the panel opens).
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onEngineState(bump), []);
  const engine = getEngine();
  const samplesDir = engine?.info.paths.samples;
  // The load is kept with the name it belongs to: a render for another name shows loading, never the old wave.
  const [held, setHeld] = useState<{ name: string; load: WaveLoad }>({ name, load: { kind: "loading" } });

  useEffect(() => {
    if (!samplesDir) return;
    let live = true;
    setHeld({ name, load: { kind: "loading" } });
    loadSampleAudio(name, { samplesDir, known: (n) => getSample(n) !== undefined })
      .then((wave) => { if (live) setHeld({ name, load: { kind: "ready", wave } }); })
      .catch((e: unknown) => { if (live) setHeld({ name, load: { kind: "error", message: e instanceof Error ? e.message : String(e) } }); });
    return () => { live = false; };
  }, [name, samplesDir]);

  if (!samplesDir) return { kind: "engine" };
  return held.name === name ? held.load : { kind: "loading" };
}
