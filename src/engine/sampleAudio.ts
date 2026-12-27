// A bundled sample's decoded audio, for the waveform. The bytes come from the bundled FLAC through the backend
// (read_binary_file) and are decoded in the webview. One load per sample: concurrent callers share it, a
// failure is not kept (the next call tries again), and a load that does not finish in time is an error.

import { invoke } from "@tauri-apps/api/core";

export type Decoded = { channels: Float32Array[]; sampleRate: number; duration: number };
export type Decoder = (bytes: ArrayBuffer) => Promise<Decoded>;

/** How long a load may take before it counts as failed. A late answer after that is ignored. */
export const LOAD_TIMEOUT_MS = 10_000;

export type SampleAudioDeps = {
  /** The engine's samples folder (absolute). */
  samplesDir: string;
  /** Whether the engine has a sample by this name. */
  known: (name: string) => boolean;
  read?: (path: string) => Promise<Uint8Array>;
  decode?: Decoder;
  timeoutMs?: number;
};

const cache = new Map<string, Promise<Decoded>>();

/** Reads the file's bytes through the backend. */
async function readBundled(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<number[]>("read_binary_file", { path }));
}

/** Decodes with the webview's audio decoder. The output rate is the decoder's, so duration is kept, not frames. */
export async function decodeInWebview(bytes: ArrayBuffer): Promise<Decoded> {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const buf = await ctx.decodeAudioData(bytes);
  const channels = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  return { channels, sampleRate: buf.sampleRate, duration: buf.duration };
}

/** The decoded audio of a sample. Rejects with a reason when the sample is unknown, the read or decode fails,
 *  or the load takes longer than the timeout. */
export function loadSampleAudio(name: string, deps: SampleAudioDeps): Promise<Decoded> {
  if (!deps.known(name)) return Promise.reject(new Error(`${name} is not in the engine's samples`));
  const path = `${deps.samplesDir}/${name}.flac`;
  const hit = cache.get(path);
  if (hit) return hit;
  const read = deps.read ?? readBundled;
  const decode = deps.decode ?? decodeInWebview;
  const ms = deps.timeoutMs ?? LOAD_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: loading took more than ${ms / 1000} s`)), ms);
  });
  const load = Promise.race([read(path).then((b) => decode(b.slice().buffer)), timeout]).finally(() => clearTimeout(timer));
  cache.set(path, load);
  // A failure is not kept: the next call starts a new load.
  load.catch(() => { if (cache.get(path) === load) cache.delete(path); });
  return load;
}

/** Forget every loaded sample (tests only: nothing in the app calls it yet, so loads stay for the app's life). */
export function clearSampleAudio(): void {
  cache.clear();
}
