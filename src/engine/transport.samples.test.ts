// Play and Bounce wait for the song's user samples: Play starts when they are ready (or after the wait,
// without the ones that are not), Stop cancels a waiting Play, and a sample that arrives during playback
// is sent to the engine.
import { describe, expect, it, vi } from "vitest";
import { freshEngine } from "../test/engine";
import { tauri } from "../test/tauri";
import { notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";
import type { Project } from "../project/types";

const ID = "user:" + "ab".repeat(32);
const info = { bufnum: 1000, frames: 4410, channels: 1, sample_rate: 44100 };
const flush = () => new Promise((r) => setTimeout(r, 0));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** The sample tracks in the snapshot a command was sent with. */
function snapTracks(cmd: string, call = -1): string[] {
  const calls = tauri.callsTo(cmd);
  const snap = (calls.at(call)?.snapshot ?? {}) as { tracks: Array<{ id: string }> };
  return snap.tracks.map((t) => t.id);
}

const song = (): Project => project([synthTrack("s"), sampleTrack("k", ID)], []);

describe("Play waits for the user samples", () => {
  it("a song whose samples are loaded starts at once, as before", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.sample_load = () => info;
    await (await import("./userSamples")).waitForSamples([ID]);
    tauri.calls = [];
    transport.transportPlay(0, song());
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
  });

  it("Play waits for a sample that is loading, then starts with it", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    transport.transportPlay(0, song());
    await flush();
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
    expect(snapTracks("transport_play")).toEqual(["s", "k"]);
  });

  it("Stop during the wait means Play never starts", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    transport.transportPlay(0, song());
    transport.transportStop();
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
  });

  it("the recorder's count-in (Play with a 1-bar count-in) waits too, and Stop cancels it", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    transport.transportPlay(0, song(), {}, 1);
    transport.transportStop();
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
  });

  it("a random table that settles while Play waits for a sample sends nothing until the sample is ready", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    const { STREAM_LENGTH } = await import("../code/random");
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    tauri.handlers.random_table = () => new Array<number>(STREAM_LENGTH).fill(0.25);
    const code = { source: "play 60\nsleep 1", valid: "play 60\nsleep 1", seed: 0 };
    const withCode = project([synthTrack("s"), sampleTrack("k", ID)], [region("c1", "s", 0, 2, notePattern(1, []), { code })]);
    transport.transportPlay(0, withCode);
    await randomTable.load();
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_update")).toHaveLength(0);
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
  });

  it("a sample that never loads: Play goes ahead after the wait, without its track, and says why", async () => {
    vi.useFakeTimers();
    try {
      const { transport } = await freshEngine();
      const { playbackNotice } = await import("./notice");
      tauri.handlers.sample_load = () => new Promise(() => {});
      transport.transportPlay(0, song());
      await vi.advanceTimersByTimeAsync(15_000);
      expect(tauri.callsTo("transport_play")).toHaveLength(1);
      expect(snapTracks("transport_play")).toEqual(["s"]);
      expect(playbackNotice()).toContain("is silent: still loading");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a sample that fails: the track is silent and the notice gives the reason", async () => {
    const { transport } = await freshEngine();
    const { playbackNotice } = await import("./notice");
    tauri.handlers.sample_load = () => Promise.reject(new Error("could not load /x/k.wav: file not found"));
    transport.transportPlay(0, song());
    await new Promise((r) => setTimeout(r, 10));
    expect(snapTracks("transport_play")).toEqual(["s"]);
    expect(playbackNotice()).toContain("is silent: could not load /x/k.wav: file not found");
  });

  it("a sample that arrives during playback is sent to the engine, and its track sounds", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    transport.transportPlay(0, project([synthTrack("s")], []));
    await flush();
    transport.transportUpdate(song());   // the song now uses the sample, which is still loading
    expect(tauri.callsTo("transport_update")).toHaveLength(1);
    expect(snapTracks("transport_update")).toEqual(["s"]);
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(snapTracks("transport_update", -1)).toEqual(["s", "k"]);
  });

  it("after an engine restart the sample is loaded again when Play next waits for it", async () => {
    const { transport, client } = await freshEngine();
    tauri.handlers.sample_load = () => info;
    transport.transportPlay(0, song());
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("sample_load")).toHaveLength(1);
    await client.restartEngine();
    tauri.calls = [];
    transport.transportPlay(0, song());
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("sample_load")).toHaveLength(1);
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
  });
});

describe("Bounce waits for the user samples and lists the tracks that will be silent", () => {
  it("bounceNotices names a track whose sample failed", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.sample_load = () => Promise.reject(new Error("could not load /x/k.wav: file not found"));
    const notices = await transport.bounceNotices(song());
    expect(notices.join(" ")).toContain("k is silent: could not load /x/k.wav");
  });

  it("bounceNotices is empty for a song with no user samples", async () => {
    const { transport } = await freshEngine();
    expect(await transport.bounceNotices(project([synthTrack("s")], []))).toEqual([]);
  });
});

describe("a sample that keeps failing does not keep the song re-sending", () => {
  it("edits during playback do not retry the failed sample or re-send the snapshot on its failure", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.sample_load = () => Promise.reject(new Error("could not load /x/k.wav: file not found"));
    transport.transportPlay(0, song());
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("sample_load")).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      transport.transportUpdate(song());
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(tauri.callsTo("sample_load")).toHaveLength(1);
    expect(tauri.callsTo("transport_update")).toHaveLength(3);
  });
});

describe("notices for silent tracks", () => {
  it("a bundled sample name the engine does not have is reported as silent, not dropped without a word", async () => {
    const { transport } = await freshEngine();
    const { notices } = transport.buildSnapshotWithNotices(project([synthTrack("s"), sampleTrack("x", "no_such_name")], []));
    expect(notices.join(" ")).toContain("x is silent: unknown sample");
  });
});

describe("a bounce records the song as it is when it starts, not as it was when Export was clicked", () => {
  it("an edit made while the bounce waited for a sample is in the file", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    let current = song();
    const started = transport.bounceStart("/x/out.wav", 0, 2, () => current);
    // The user adds a sample track while the bounce waits for the first one.
    current = project([synthTrack("s"), sampleTrack("k", ID), synthTrack("added")], []);
    d.resolve(info);
    await started;
    expect(snapTracks("bounce_start")).toEqual(["s", "k", "added"]);
  });
});

describe("the count-in and the recording wait for the samples too", () => {
  it("a Play with a count-in sends nothing, count-in included, until its sample is ready; then it sends the count-in", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    transport.transportPlay(0, song(), {}, 4);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
    d.resolve(info);
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
    expect(tauri.callsTo("transport_play")[0]).toMatchObject({ fromBar: 0, countIn: 4 });
  });

  it("a bounce does not start recording until its sample is ready", async () => {
    const { transport } = await freshEngine();
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    const started = transport.bounceStart("/x/out.wav", 0, 2, () => song());
    await new Promise((r) => setTimeout(r, 10));
    expect(tauri.callsTo("bounce_start")).toHaveLength(0);
    d.resolve(info);
    await started;
    expect(tauri.callsTo("bounce_start")).toHaveLength(1);
    expect(snapTracks("bounce_start")).toEqual(["s", "k"]);
  });
});
