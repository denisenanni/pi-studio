import { beforeEach, describe, expect, it } from "vitest";
import { freshEngine, sentMessages } from "../test/engine";
import { tauri } from "../test/tauri";
import { note, notePattern, project, region, synthTrack } from "../test/builders";

const song = () => project([synthTrack("lead")], [region("r1", "lead", 0, 2, notePattern(1, [note(0, 60)]))]);
const TRACKS_GROUP = 31000;

let eng: Awaited<ReturnType<typeof freshEngine>>;
let restart: typeof import("./restart");
beforeEach(async () => {
  eng = await freshEngine();
  restart = await import("./restart"); // same module copies as the engine just booted
  eng.mixer.syncMixer(song());
  tauri.calls = [];
});

describe("audio engine restart", () => {
  it("the mixer forgets the old server's nodes and rebuilds every track on the new one", () => {
    const old = eng.mixer.trackNodes("lead")!.group;
    eng.mixer.resetMixer();
    expect(eng.mixer.trackNodes("lead")).toBeUndefined();
    const from = sentMessages().length;
    eng.mixer.syncMixer(song());
    const after = sentMessages().slice(from);
    expect(after).toContainEqual({ address: "/g_new", args: [TRACKS_GROUP, 0, 0] });
    const rebuilt = eng.mixer.trackNodes("lead")!;
    expect(after).toContainEqual({ address: "/g_new", args: [rebuilt.group, 1, TRACKS_GROUP] });
    expect(rebuilt.group).not.toBe(old); // fresh ids, so nothing points at the dead server
  });

  it("stops playback first, boots a new engine, then rebuilds the mixer", async () => {
    tauri.handlers.engine_restart = tauri.handlers.engine_boot!;
    const r = await restart.restartAudioEngine(song());
    expect(r).toEqual({ ok: true });
    expect(eng.client.getEngine()).not.toBeNull();
    const order = tauri.calls.map((c) => c.cmd);
    expect(order.indexOf("transport_stop")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("transport_stop")).toBeLessThan(order.indexOf("engine_restart"));
    expect(order.indexOf("engine_restart")).toBeLessThan(order.indexOf("engine_send"));
    // the containers are created again on the new server, not merely updated
    const afterRestart = tauri.calls.slice(order.indexOf("engine_restart")).filter((c) => c.cmd === "engine_send")
      .flatMap((c) => c.args.msgs as { address: string; args: unknown[] }[]);
    expect(afterRestart).toContainEqual({ address: "/g_new", args: [TRACKS_GROUP, 0, 0] });
  });

  it("a failed restart says so, leaves no engine, and sends nothing to the mixer", async () => {
    tauri.handlers.engine_restart = () => { throw "scsynth did not answer"; };
    const r = await restart.restartAudioEngine(song());
    expect(r.ok).toBe(false);
    expect(eng.client.getEngine()).toBeNull();
    expect(eng.client.getEngineError()).toContain("scsynth did not answer");
    expect(tauri.callsTo("engine_send")).toHaveLength(0);
  });

  it("a running bounce refuses the restart before anything is stopped or cleared", async () => {
    tauri.handlers.engine_restart_refusal = () => "Bouncing take.wav — finish or cancel it first";
    const r = await restart.restartAudioEngine(song());
    expect(r).toEqual({ ok: false, error: "Bouncing take.wav — finish or cancel it first" });
    const cmds = tauri.calls.map((c) => c.cmd);
    expect(cmds).not.toContain("engine_restart");
    expect(cmds).not.toContain("transport_stop");
    expect(eng.client.getEngine()).not.toBeNull(); // the old engine is still the engine
    expect(eng.mixer.trackNodes("lead")).toBeDefined(); // and its mixer is intact
  });

  it("tells the user each step: restarting, then the result", async () => {
    tauri.handlers.engine_restart = tauri.handlers.engine_boot!;
    const said: string[] = [];
    await restart.restartWithMessages(song(), (text, error) => said.push(`${error ? "!" : ""}${text}`));
    expect(said).toEqual(["Restarting the audio engine…", "Audio engine restarted"]);
  });

  it("two restarts requested at once run one restart and leave the mixer on the new engine", async () => {
    const boot = tauri.handlers.engine_boot!;
    tauri.handlers.engine_restart = async (args) => { await new Promise((r) => setTimeout(r, 20)); return boot(args); };
    const [a, b] = await Promise.all([restart.restartAudioEngine(song()), restart.restartAudioEngine(song())]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(tauri.callsTo("engine_restart")).toHaveLength(1);
    expect(eng.mixer.trackNodes("lead")).toBeDefined();
  });

  it("the mixer rebuilds on a new engine even when nothing reset it", async () => {
    tauri.handlers.engine_restart = tauri.handlers.engine_boot!;
    await eng.client.restartEngine();
    const from = sentMessages().length;
    eng.mixer.syncMixer(song());
    expect(sentMessages().slice(from)).toContainEqual({ address: "/g_new", args: [TRACKS_GROUP, 0, 0] });
  });

  it("subscribers see booting, then ready after a restart; a failed restart shows the error", async () => {
    const seen: string[] = [];
    const stop = eng.client.onEngineState(() =>
      seen.push(eng.client.getEngine() ? "ready" : eng.client.getEngineError() ? "error" : "booting"));
    tauri.handlers.engine_restart = tauri.handlers.engine_boot!;
    await eng.client.restartEngine();
    expect(seen).toEqual(["booting", "ready"]);
    tauri.handlers.engine_restart = () => { throw "no answer"; };
    await eng.client.restartEngine();
    expect(seen.slice(2)).toEqual(["booting", "error"]);
    stop();
  });

  it("a library preview started before a restart is forgotten: stopping it later frees nothing on the new server", async () => {
    const preview = await import("../engine/preview");
    tauri.handlers.engine_restart = tauri.handlers.engine_boot!;
    preview.previewLibrarySynth("beep", 60);
    const started = sentMessages().find((m) => m.address === "/s_new")!;
    const staleId = started.args[1];
    await restart.restartAudioEngine(song());
    preview.stopLibraryPreview();
    expect(sentMessages().filter((m) => m.address === "/n_free" && m.args[0] === staleId)).toHaveLength(0);
  });

  it("the playback is sent back to bar 1 before the engine is replaced, and not when a bounce refuses", async () => {
    const order: string[] = [];
    const boot = tauri.handlers.engine_boot!;
    tauri.handlers.engine_restart = (args) => { order.push("engine_restart"); return boot(args); };
    await restart.restartAudioEngine(song(), { beforeRestart: () => order.push("beforeRestart") });
    expect(order).toEqual(["beforeRestart", "engine_restart"]);

    order.length = 0;
    tauri.handlers.engine_restart_refusal = () => "Bounce running — finish or cancel it first";
    const r = await restart.restartAudioEngine(song(), { beforeRestart: () => order.push("beforeRestart") });
    expect(r.ok).toBe(false);
    expect(order).toEqual([]);
  });

  it("a step that throws reports the error instead of leaving the restart message hanging", async () => {
    const said: [string, boolean | undefined][] = [];
    const broken = () => { throw new Error("sample map missing"); };
    const r = await restart.restartWithMessages(song(), (text, error) => said.push([text, error]), { beforeRestart: broken });
    expect(r.ok).toBe(false);
    expect(said.at(-1)?.[1]).toBe(true);
    expect(said.at(-1)?.[0]).toContain("sample map missing");
  });
});
