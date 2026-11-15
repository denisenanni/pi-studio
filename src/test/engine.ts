// Boots the engine client against the fake Tauri backend and captures the OSC it sends.
import { tauri } from "./tauri";
import type { OscMsg } from "../engine/client";

export type SentBundle = { msgs: OscMsg[]; atUnixMs: number | null };

export const FAKE_SAMPLES = [
  { name: "bd_haus", bufnum: 0, channels: 2, frames: 22050, sample_rate: 44100 },
  { name: "elec_tick", bufnum: 1, channels: 2, frames: 4410, sample_rate: 44100 },
  { name: "drum_cymbal_closed", bufnum: 2, channels: 1, frames: 11025, sample_rate: 44100 },
  { name: "loop_amen", bufnum: 3, channels: 2, frames: 77000, sample_rate: 44100 },
];

/** Answer engine_boot with a fake server, so getEngine() works; call initEngine() after this. */
export function fakeEngineBackend() {
  tauri.handlers.engine_boot = () => ({
    paths: { scsynth: "", plugins: "", synthdefs: "", samples: "" },
    status: { ugens: 0, synths: 0, groups: 0, synthdefs: 164, avg_cpu: 0, peak_cpu: 0, sample_rate: 44100 },
    samples: FAKE_SAMPLES,
  });
}

/** Every OSC bundle the frontend sent (engine_send calls), oldest first. */
export function sentBundles(): SentBundle[] {
  return tauri.callsTo("engine_send").map((a) => ({ msgs: a.msgs as OscMsg[], atUnixMs: (a.atUnixMs as number | null) ?? null }));
}

/** All sent messages, flattened. */
export function sentMessages(): OscMsg[] {
  return sentBundles().flatMap((b) => b.msgs);
}

/**
 * Fresh copies of the engine modules (the mixer keeps module-level state), booted against the
 * fake backend, with the recorded calls cleared — so each test sees only its own OSC.
 */
export async function freshEngine() {
  const { vi } = await import("vitest");
  vi.resetModules();
  tauri.reset();
  fakeEngineBackend();
  const client = await import("../engine/client");
  await client.initEngine();
  const mixer = await import("../engine/mixer");
  const transport = await import("../engine/transport");
  tauri.calls = [];
  return { client, mixer, transport };
}
