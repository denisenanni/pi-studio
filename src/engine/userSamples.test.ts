// The user-sample registry: loads on demand, shared while in flight, failures and silence reported,
// freed on request, and forgotten on an engine restart.
import { describe, expect, it } from "vitest";
import { freshEngine } from "../test/engine";
import { tauri } from "../test/tauri";
import { project, sampleTrack, synthTrack } from "../test/builders";

const ID = "user:" + "ab".repeat(32);
const OTHER = "user:" + "cd".repeat(32);
const info = (id: string) => ({ bufnum: 1000, frames: 4410, channels: 1, sample_rate: 44100, name: id });

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("user-sample registry", () => {
  it("loads only the samples the song's sample tracks use", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    const song = project([synthTrack("s"), sampleTrack("k", ID), sampleTrack("b", "bd_haus")], []);
    expect(us.userSampleIds(song)).toEqual([ID]);
    expect((await us.waitForSamples(us.userSampleIds(song))).size).toBe(0);
    expect(tauri.callsTo("sample_load")).toEqual([{ id: ID }]);
    expect(client.getSample(ID)).toMatchObject({ name: ID, bufnum: 1000, channels: 1 });
    expect(client.getSample("bd_haus")).toBeDefined();   // bundled, untouched
  });

  it("forgetting a loaded sample takes it out of the engine's registry", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    await us.loadUserSample(ID);
    expect(client.getSample(ID)).toBeDefined();
    us.forgetUserSample(ID);
    expect(client.getSample(ID)).toBeUndefined();
    expect(us.isSampleReady(ID)).toBe(false);
  });

  it("a sample forgotten while it loads is not registered when its load answers late", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    const p = us.loadUserSample(ID);
    us.forgetUserSample(ID);
    d.resolve(info(ID));
    await p;
    expect(client.getSample(ID)).toBeUndefined();
    expect(us.isSampleReady(ID)).toBe(false);
  });

  it("an old load that answers after its sample was forgotten and loaded again does not stand in for the new one", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    tauri.handlers.sample_load = () => first.promise;
    const p1 = us.loadUserSample(ID);
    us.forgetUserSample(ID);
    tauri.handlers.sample_load = () => second.promise;
    const p2 = us.loadUserSample(ID);
    first.resolve(info(ID));
    await p1;
    expect(client.getSample(ID)).toBeUndefined();
    expect(us.isSampleReady(ID)).toBe(false);
    second.resolve(info(ID));
    await p2;
    expect(client.getSample(ID)).toBeDefined();
    expect(us.isSampleReady(ID)).toBe(true);
  });

  it("a load asked for twice while in flight is sent once", async () => {
    await freshEngine();
    const us = await import("./userSamples");
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    const a = us.loadUserSample(ID);
    const b = us.loadUserSample(ID);
    d.resolve(info(ID));
    await Promise.all([a, b]);
    expect(tauri.callsTo("sample_load")).toHaveLength(1);
  });

  it("a slow load that answers inside the wait is ready when the wait ends", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = () => new Promise((r) => setTimeout(() => r(info(ID)), 60));
    expect((await us.waitForSamples([ID], 2_000)).size).toBe(0);
    expect(client.getSample(ID)).toBeDefined();
  });

  it("a load that never answers stops the wait at its limit, and says it is still loading", async () => {
    await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = () => new Promise(() => {});
    const started = Date.now();
    const problems = await us.waitForSamples([ID], 80);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(problems.get(ID)).toBe("still loading");
    expect(us.isSampleReady(ID)).toBe(false);
  });

  it("a failing load is reported with its reason, not thrown, and is tried again next time", async () => {
    await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = () => Promise.reject(new Error("could not load /x/a.wav: no such file"));
    const problems = await us.waitForSamples([ID], 2_000);
    expect(problems.get(ID)).toBe("could not load /x/a.wav: no such file");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    expect((await us.waitForSamples([ID], 2_000)).size).toBe(0);
    expect(tauri.callsTo("sample_load")).toHaveLength(2);
  });

  it("sampleFailure gives the reason only for a failed load: loading and not yet loaded are not failures", async () => {
    await freshEngine();
    const us = await import("./userSamples");
    expect(us.sampleFailure(ID)).toBeNull();
    tauri.handlers.sample_load = () => Promise.reject(new Error("could not load /x/a.wav: no such file"));
    await us.waitForSamples([ID], 2_000);
    expect(us.sampleFailure(ID)).toBe("could not load /x/a.wav: no such file");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    await us.waitForSamples([ID], 2_000);
    expect(us.sampleFailure(ID)).toBeNull();
  });

  it("freeing sends one free to the engine and forgets the samples here", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    await us.waitForSamples([ID, OTHER], 2_000);
    expect(us.hasUserSamples()).toBe(true);
    await us.freeUserSamples();
    expect(tauri.callsTo("sample_free_all")).toHaveLength(1);
    expect(us.hasUserSamples()).toBe(false);
    expect(client.getSample(ID)).toBeUndefined();
    expect(client.getSample(OTHER)).toBeUndefined();
  });

  it("an engine restart forgets the samples, and a load still in flight never registers into the new engine", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    const d = deferred<unknown>();
    tauri.handlers.sample_load = () => d.promise;
    const inFlight = us.loadUserSample(ID);
    // The engine goes down and comes back while the old load is still waiting.
    client.restartEngine().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    d.resolve(info(ID));
    await inFlight;
    expect(client.getSample(ID)).toBeUndefined();
    expect(us.isSampleReady(ID)).toBe(false);
    expect(us.hasUserSamples()).toBe(false);
  });

  it("a refused restart leaves the old engine, so its loaded samples stay loaded", async () => {
    const { client } = await freshEngine();
    const us = await import("./userSamples");
    tauri.handlers.sample_load = (a) => info(a.id as string);
    await us.waitForSamples([ID], 2_000);
    tauri.handlers.engine_restart = () => Promise.reject({ kind: "refused", message: "a bounce is running" });
    const outcome = await client.restartEngine();
    expect(outcome.kind).toBe("refused");
    expect(us.isSampleReady(ID)).toBe(true);
    expect(client.getSample(ID)).toBeDefined();
  });
});
