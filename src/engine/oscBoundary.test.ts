// What the frontend sends to scsynth, captured at the Tauri boundary (no scsynth needed).
import { beforeEach, describe, expect, it } from "vitest";
import { freshEngine, sentMessages } from "../test/engine";
import { tauri } from "../test/tauri";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";
import type { Project, Track } from "../project/types";
import type { OscMsg } from "./client";
import { changeSynth } from "../project/synthParams";

const TRACKS_GROUP = 31000, SUM_BUS = 18;
const TAIL = 1, HEAD = 0, AFTER = 3;
const addr = (a: string) => (m: OscMsg) => m.address === a;
let eng: Awaited<ReturnType<typeof freshEngine>>;
beforeEach(async () => { eng = await freshEngine(); });

const song = (lead: Partial<Track> = {}, extra: Track[] = []): Project => project(
  [synthTrack("lead", lead), sampleTrack("kick"), ...extra],
  [region("r1", "lead", 0, 2, notePattern(1, [note(0, 60)])), region("r2", "kick", 0, 2, hitPattern(1, [0, 8]))],
);

describe("mixer graph", () => {
  it("builds containers, then per track: group → synth group → fx group, strip and meter", () => {
    eng.mixer.syncMixer(song());
    const msgs = sentMessages();
    expect(msgs.slice(0, 4)).toEqual([
      { address: "/n_free", args: [31000] }, { address: "/n_free", args: [31001] },
      { address: "/g_new", args: [31000, HEAD, 0] }, { address: "/g_new", args: [31001, AFTER, 31000] },
    ]);
    const n = eng.mixer.trackNodes("lead")!;
    expect(msgs).toContainEqual({ address: "/g_new", args: [n.group, TAIL, TRACKS_GROUP] });
    expect(msgs).toContainEqual({ address: "/g_new", args: [n.synthGroup, HEAD, n.group] });
    expect(msgs).toContainEqual({ address: "/g_new", args: [n.fxGroup, AFTER, n.synthGroup] });
    const strip = msgs.find((m) => m.address === "/s_new" && m.args[1] === n.strip)!;
    expect(strip.args.slice(0, 4)).toEqual(["sonic-pi-fx_pan", n.strip, TAIL, n.group]);
    expect(strip.args).toEqual(expect.arrayContaining(["in_bus", n.bus, "out_bus", SUM_BUS]));
    expect(eng.mixer.trackNodes("kick")!.bus).not.toBe(n.bus); // private bus per track
  });
  it("deleting a track frees its group (and nothing else)", () => {
    eng.mixer.syncMixer(song());
    const g = eng.mixer.trackNodes("kick")!.group;
    tauri.calls = [];
    eng.mixer.syncMixer(project([synthTrack("lead")], []));
    expect(sentMessages().filter(addr("/n_free"))).toEqual([{ address: "/n_free", args: [g] }]);
    expect(eng.mixer.trackNodes("kick")).toBeUndefined();
  });
  it("a fader move is a single /n_set on the strip", () => {
    eng.mixer.syncMixer(song());
    tauri.calls = [];
    eng.mixer.syncMixer(song({ volumeDb: -6 }));
    const n = eng.mixer.trackNodes("lead")!;
    expect(sentMessages()).toEqual([{ address: "/n_set", args: [n.strip, "amp", expect.closeTo(0.501, 3), "pan", 0] }]);
  });
  it("muting a track sets its strip amp to 0", () => {
    eng.mixer.syncMixer(song());
    tauri.calls = [];
    eng.mixer.syncMixer(song({ mute: true }));
    expect(sentMessages()).toEqual([{ address: "/n_set", args: [eng.mixer.trackNodes("lead")!.strip, "amp", 0, "pan", 0] }]);
  });
  it("soloing another track silences the non-soloed ones", () => {
    eng.mixer.syncMixer(song({}, [synthTrack("solo")]));
    tauri.calls = [];
    eng.mixer.syncMixer(song({}, [synthTrack("solo", { solo: true })]));
    const msgs = sentMessages();
    expect(msgs).toContainEqual({ address: "/n_set", args: [eng.mixer.trackNodes("lead")!.strip, "amp", 0, "pan", 0] });
    expect(msgs).toContainEqual({ address: "/n_set", args: [eng.mixer.trackNodes("kick")!.strip, "amp", 0, "pan", 0] });
    expect(msgs.some((m) => m.args[0] === eng.mixer.trackNodes("solo")!.strip)).toBe(false); // stays audible
  });
  it("adding an FX rebuilds that track's FX group; changing a param is a live /n_set", () => {
    eng.mixer.syncMixer(song());
    const n = eng.mixer.trackNodes("lead")!;
    tauri.calls = [];
    eng.mixer.syncMixer(song({ fxChain: [{ id: "f", fxKey: "reverb", params: { mix: 0.4 } }] }));
    const msgs = sentMessages();
    expect(msgs[0]).toEqual({ address: "/g_freeAll", args: [n.fxGroup] });
    expect(msgs[1].args.slice(0, 4)).toEqual(["sonic-pi-fx_reverb", expect.any(Number), TAIL, n.fxGroup]);
    expect(msgs).toContainEqual({ address: "/n_set", args: [n.strip, "in_bus", n.bus + 2] });
    const fxNode = msgs[1].args[1];
    tauri.calls = [];
    eng.mixer.syncMixer(song({ fxChain: [{ id: "f", fxKey: "reverb", params: { mix: 0.7 } }] }));
    expect(sentMessages()).toEqual([{ address: "/n_set", args: [fxNode, "mix", 0.7] }]);
  });
});

describe("sequencer snapshot", () => {
  it("routes each track to its mixer synth group and bus", () => {
    const snap = eng.transport.buildSnapshot(song());
    const n = eng.mixer.trackNodes("lead")!;
    const lead = snap.tracks.find((t) => t.id === "lead")!;
    expect([lead.group, lead.bus, lead.synthdef]).toEqual([n.synthGroup, n.bus, "sonic-pi-beep"]);
    expect(snap.tracks.find((t) => t.id === "kick")!.bufnum).toBe(0);
  });
  it("a changed instrument reaches the sequencer: its synthdef and parameters", () => {
    const before = synthTrack("lead", { synth: "prophet", params: { cutoff: 80, res: 0.3 }, rrandParams: { release: [0.2, 0.6] } });
    const lead = { ...before, ...changeSynth(before, "tb303") };
    const t = eng.transport.buildSnapshot(song(lead)).tracks.find((x) => x.id === "lead")!;
    expect(t).toMatchObject({ synthdef: "sonic-pi-tb303", params: { cutoff: 80, res: 0.3 }, rrand: { release: [0.2, 0.6] } });
    expect(eng.transport.buildSnapshot(song({ synth: "bass_foundation" })).tracks.find((x) => x.id === "lead")!.synthdef).toBe("sonic-pi-bass_foundation");
  });
  it("has a metronome only when it's on", () => {
    expect(eng.transport.buildSnapshot(song()).metronome).toBeNull();
    expect(eng.transport.buildSnapshot(song(), { metronome: true }).metronome).toMatchObject({ bus: SUM_BUS, bufnum: 1 });
  });
  it("a bounce never includes the metronome", async () => {
    await eng.transport.bounceStart("/tmp/x.wav", 0, 2, () => song());
    const [args] = tauri.callsTo("bounce_start");
    expect(args).toMatchObject({ path: "/tmp/x.wav", fromBar: 0, toBar: 2 });
    expect((args.snapshot as { metronome: unknown }).metronome).toBeNull();
  });
});
