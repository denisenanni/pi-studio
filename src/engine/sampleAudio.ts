// A bundled sample's waveform summary. The bytes come from the bundled FLAC through the backend
// (read_binary_file) and are decoded in the webview; only the peaks, duration and channel count are kept, so
// the decoded audio is freed when the load ends. One load per sample: concurrent callers share it, a failure
// is not kept (the next call tries again), and a load that does not finish in time is an error.

import { invoke } from "@tauri-apps/api/core";
import { bucketPeaks, type Peaks } from "../project/waveform";

export type Decoded = { channels: Float32Array[]; sampleRate: number; duration: number };
export type Decoder = (bytes: ArrayBuffer) => Promise<Decoded>;
/** What the Inspector draws from: peaks per channel at PEAK_BUCKETS, and the sample's shape. */
export type SampleWave = { duration: number; channels: number; peaks: Peaks[] };
/** Buckets per channel kept for drawing. */
export const PEAK_BUCKETS = 512;

/** How long a load may take before it counts as failed. A late answer after that is ignored. */
export const LOAD_TIMEOUT_MS = 10_000;

export type SampleAudioDeps = {
  /** The engine's samples folder (absolute), for a bundled sample. */
  samplesDir?: string;
  /** The file to read, when it is not a bundled sample (an imported sample's library file). */
  path?: string;
  /** Whether the engine has a sample by this name. */
  known: (name: string) => boolean;
  read?: (path: string) => Promise<Uint8Array>;
  decode?: Decoder;
  timeoutMs?: number;
};

const cache = new Map<string, Promise<SampleWave>>();

/** Reads the file's bytes through the backend. */
async function readBundled(path: string): Promise<Uint8Array> {
  // The backend sends the file as raw bytes: an ArrayBuffer, not a JSON array of numbers.
  return new Uint8Array(await invoke<ArrayBuffer>("read_binary_file", { path }));
}

/** The part of a decoded sample that is kept: its shape and its peaks. */
export function summarize(d: Decoded): SampleWave {
  return {
    duration: d.duration,
    channels: d.channels.length,
    peaks: d.channels.map((c) => bucketPeaks(c, PEAK_BUCKETS)),
  };
}

/** Decodes with the webview's audio decoder. The decoder resamples to 44.1 kHz, so the duration is kept, not the frame count. */
export async function decodeInWebview(bytes: ArrayBuffer): Promise<Decoded> {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const buf = await ctx.decodeAudioData(bytes);
  const channels = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  return { channels, sampleRate: buf.sampleRate, duration: buf.duration };
}

/** The decoded audio of a sample. Rejects with a reason when the sample is unknown, the read or decode fails,
 *  or the load takes longer than the timeout. */
export function loadSampleAudio(name: string, deps: SampleAudioDeps): Promise<SampleWave> {
  if (!deps.known(name)) return Promise.reject(new Error(`${name} is not in the engine's samples`));
  const path = deps.path ?? (deps.samplesDir === undefined ? undefined : `${deps.samplesDir}/${name}.flac`);
  if (path === undefined) return Promise.reject(new Error(`${name}: no file to read`));
  const hit = cache.get(path);
  if (hit) return hit;
  const read = deps.read ?? readBundled;
  const decode = deps.decode ?? decodeInWebview;
  const ms = deps.timeoutMs ?? LOAD_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name}: loading took more than ${ms / 1000} s`)), ms);
  });
  // The bytes are handed over without a copy when the view covers its whole buffer (the read makes one).
  const whole = (b: Uint8Array) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer) as ArrayBuffer;
  const load = Promise.race([read(path).then((b) => decode(whole(b))).then(summarize), timeout]).finally(() => clearTimeout(timer));
  cache.set(path, load);
  // A failure is not kept: the next call starts a new load.
  load.catch(() => { if (cache.get(path) === load) cache.delete(path); });
  return load;
}

/** Forget every loaded sample (tests only: nothing in the app calls it yet, so loads stay for the app's life). */
export function clearSampleAudio(): void {
  cache.clear();
}
