// The decoded waveform of a sample, for the Inspector: loads it once per sample through the engine's samples folder,
// and says why when it cannot (no engine yet, an unknown name, a read or decode failure). An imported sample is read
// from its library file, so it needs no engine. A result for a sample the panel no longer shows is dropped.

import { useEffect, useReducer, useState } from "react";
import { getEngine, getSample, onEngineState } from "../engine/client";
import { loadSampleAudio, type SampleWave } from "../engine/sampleAudio";
import { samplePath } from "../engine/userSamples";
import { isUserSample } from "../project/types";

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
  const imported = isUserSample(name);
  // The load is kept with the name it belongs to: a render for another name shows loading, never the old wave.
  const [held, setHeld] = useState<{ name: string; load: WaveLoad }>({ name, load: { kind: "loading" } });

  useEffect(() => {
    if (!imported && !samplesDir) return;
    let live = true;
    setHeld({ name, load: { kind: "loading" } });
    const source = imported
      ? samplePath(name).then((path) => ({ path, known: () => true }))
      : Promise.resolve({ samplesDir: samplesDir!, known: (n: string) => getSample(n) !== undefined });
    source.then((deps) => loadSampleAudio(name, deps))
      .then((wave) => { if (live) setHeld({ name, load: { kind: "ready", wave } }); })
      .catch((e: unknown) => { if (live) setHeld({ name, load: { kind: "error", message: e instanceof Error ? e.message : String(e) } }); });
    return () => { live = false; };
  }, [name, samplesDir, imported]);

  if (!imported && !samplesDir) return { kind: "engine" };
  return held.name === name ? held.load : { kind: "loading" };
}
