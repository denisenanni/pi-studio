// Code regions in the playback and bounce snapshots (M1.4): the timed notes, the wait for the random
// table, and the one re-send when it arrives.
import { describe, expect, it } from "vitest";
import { freshEngine } from "../test/engine";
import { tauri } from "../test/tauri";
import { notePattern, project, region, synthTrack } from "../test/builders";
import { STREAM_LENGTH } from "../code/random";
import type { Project } from "../project/types";

const codeRegion = (source: string) =>
  region("c1", "t1", 0, 2, notePattern(1, []), { code: { source, valid: source, seed: 0 } });
const song = (source = "play 60\nsleep 1"): Project => project([synthTrack("t1")], [codeRegion(source)]);
const table = () => new Array<number>(STREAM_LENGTH).fill(0.25);
const MISSING = "Random functions need Sonic Pi installed on this Mac";

/** A promise the test resolves by hand, so the table can be slow. */
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("code regions in the snapshot", () => {
  it("a code region's snapshot carries its timed notes, on its track's synth", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    tauri.handlers.random_table = table;
    await randomTable.load();
    const r = transport.buildSnapshot(song()).tracks[0].regions[0];
    expect(r.timed).toHaveLength(2);   // a 2-bar region: two 1-bar passes, one note each
    expect(r.timed?.[0]).toMatchObject({ offsetBars: 0, synthdef: "sonic-pi-beep", note: 60 });
    expect(r.timed?.[1]).toMatchObject({ offsetBars: 1, synthdef: "sonic-pi-beep", note: 60 });
    expect(r.timed?.[0].params).toHaveProperty("release");   // the synth's default, not an empty note
  });

  it("a region without code has no timed notes, so the fixtures stay as they are", async () => {
    const { transport } = await freshEngine();
    const plain = project([synthTrack("t1")], [region("r1", "t1", 0, 1, notePattern(1, []))]);
    expect(transport.buildSnapshot(plain).tracks[0].regions[0]).not.toHaveProperty("timed");
  });

  it("while the table loads, playback starts silent for passes that draw, and the arrival re-sends the snapshot once", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    const d = deferred<number[]>();
    tauri.handlers.random_table = () => d.promise;
    tauri.handlers.transport_play = () => undefined;
    tauri.handlers.transport_update = () => undefined;
    const drawing = song("play rrand_i(40, 80)\nsleep 1");
    transport.transportPlay(0, drawing);
    expect(randomTable.current.status).toBe("loading");
    const first = tauri.callsTo("transport_play")[0].snapshot as { tracks: { regions: { timed?: unknown[] }[] }[] };
    expect(first.tracks[0].regions[0].timed).toEqual([]);
    expect(tauri.callsTo("transport_update")).toHaveLength(0);

    d.resolve(table());
    await flush();
    const updates = tauri.callsTo("transport_update");
    expect(updates).toHaveLength(1);
    const again = updates[0].snapshot as { tracks: { regions: { timed?: unknown[] }[] }[] };
    expect(again.tracks[0].regions[0].timed).toHaveLength(2);   // both passes now play
    transport.transportStop();
    await flush();
  });

  it("a bounce waits for the table, then records the notes", async () => {
    const { transport } = await freshEngine();
    const d = deferred<number[]>();
    tauri.handlers.random_table = () => d.promise;
    const bounce = transport.bounceStart("/tmp/x.wav", 0, 2, () => song("play rrand_i(40, 80)\nsleep 1"));
    await flush();
    expect(tauri.callsTo("bounce_start")).toHaveLength(0);   // nothing recorded while the table loads
    d.resolve(table());
    await bounce;
    const sent = tauri.callsTo("bounce_start")[0].snapshot as { tracks: { regions: { timed?: unknown[] }[] }[] };
    expect(sent.tracks[0].regions[0].timed).toHaveLength(2);
  });

  it("a bounce warns before it starts when the table is missing: the region is named and the bounce still records, with it silent", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = () => Promise.reject(new Error(MISSING));
    const notices = await transport.bounceNotices(song("play rrand_i(40, 80)"));
    expect(notices).toEqual([`c1: ${MISSING}`]);
    await transport.bounceStart("/tmp/x.wav", 0, 2, () => song("play rrand_i(40, 80)"));
    expect(tauri.callsTo("bounce_start")).toHaveLength(1);
  });

  it("a song that draws no random numbers has no random notice when the table is missing", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = () => Promise.reject(new Error(MISSING));
    expect(await transport.bounceNotices(song("play 60\nsleep 1"))).toEqual([]);
  });
});

describe("playback notices and song-wide caps (review of M1.4)", () => {
  it("a table that fails to load while playing shows a notice, and the snapshot is still sent", async () => {
    const { transport } = await freshEngine();
    const notice = await import("./notice");
    const { randomTable } = await import("../code/randomTable");
    const seen: (string | null)[] = [];
    notice.subscribePlaybackNotice((t) => seen.push(t));
    tauri.handlers.random_table = () => Promise.reject(new Error(MISSING));
    tauri.handlers.transport_play = () => undefined;
    transport.transportPlay(0, song("play rrand_i(40, 80)\nsleep 1"));
    await flush();
    expect(randomTable.current.status).toBe("error");
    expect(tauri.callsTo("transport_play")).toHaveLength(1);
    expect(seen.at(-1)).toBe(`c1: ${MISSING}`);
    transport.transportStop();
    expect(seen.at(-1)).toBeNull();
  });

  it("the song's note budget is shared by its regions: the one past it is silent with a notice that names it", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    tauri.handlers.random_table = table;
    await randomTable.load();
    const many = (id: string) => region(id, "t1", 0, 1, notePattern(1, []), {
      code: { source: "4000.times do\n  play 60\n  sleep 0.001\nend", valid: "4000.times do\n  play 60\n  sleep 0.001\nend", seed: 0 },
    });
    const five = project([synthTrack("t1")], ["a", "b", "c", "d", "e"].map(many));
    const { snapshot, notices } = transport.buildSnapshotWithNotices(five);
    const counts = snapshot.tracks[0].regions.map((r) => r.timed?.length ?? 0);
    expect(counts).toEqual([4000, 4000, 4000, 4000, 0]);
    expect(notices).toEqual([expect.stringMatching(/^e: the song's note limit is used up/)]);
  });
});

describe("bounce and budget (review of M1.4 round 2)", () => {
  it("a bounce reports a code region that fails, as a playback notice", async () => {
    const { transport } = await freshEngine();
    const notice = await import("./notice");
    tauri.handlers.random_table = table;
    tauri.handlers.bounce_start = () => undefined;
    await transport.bounceStart("/tmp/x.wav", 0, 2, () => song("play 60\nsleep 1\nif tick == 1\n  x = 1 / 0\nend"));
    expect(notice.playbackNotice()).toMatch(/c1, pass 2: /);
    expect(tauri.callsTo("bounce_start")).toHaveLength(1);   // it still bounces the rest
  });

  it("a muted track's code region does not spend the song's budget", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    tauri.handlers.random_table = table;
    await randomTable.load();
    const big = "4000.times do\n  play 60\n  sleep 0.001\nend";
    const muted = region("m", "t1", 0, 4, notePattern(1, []), { code: { source: big, valid: big, seed: 0 } });
    const audible = region("a", "t2", 0, 1, notePattern(1, []), { code: { source: "play 60", valid: "play 60", seed: 0 } });
    const p = project([synthTrack("t1", { mute: true }), synthTrack("t2")], [muted, audible]);
    const { snapshot, notices } = transport.buildSnapshotWithNotices(p);
    expect(snapshot.tracks[1].regions[0].timed).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});

describe("the wait for the table is bounded (review of M1.4 round 3)", () => {
  it("a bounce whose table never answers fails after the wait, and records nothing", async () => {
    const { transport } = await freshEngine();
    const { vi } = await import("vitest");
    tauri.handlers.random_table = () => new Promise<number[]>(() => {});   // never answers
    vi.useFakeTimers();
    try {
      const bounce = transport.bounceStart("/tmp/x.wav", 0, 2, () => song("play rrand_i(40, 80)"));
      const failed = expect(bounce).rejects.toThrow(/did not load in time/);
      await vi.advanceTimersByTimeAsync(transport.TABLE_WAIT_MS);
      await failed;
      expect(tauri.callsTo("bounce_start")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a song's step budget never goes negative in a later region's message", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    tauri.handlers.random_table = table;
    await randomTable.load();
    // Region a overshoots the song's step budget by a little; region b then has none left.
    const over = "50000.times do\n  nil\nend";
    const a = region("a", "t1", 0, 20, notePattern(1, []), { code: { source: over, valid: over, seed: 0 } });
    const b = region("b", "t2", 0, 2, notePattern(1, []), { code: { source: "play 60\nsleep 1\nplay 62", valid: "play 60\nsleep 1\nplay 62", seed: 0 } });
    const { notices } = transport.buildSnapshotWithNotices(project([synthTrack("t1"), synthTrack("t2")], [a, b]));
    const bNotice = notices.find((n) => n.startsWith("b:")) ?? "";
    expect(bNotice).toMatch(/step budget \(0 steps\)/);
    expect(notices.join(" ")).not.toMatch(/-\d/);
  });
});

describe("bounceNotices (the bounce dialog's list)", () => {
  it("lists what a failing code region drops, after the table has loaded", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = table;
    const notices = await transport.bounceNotices(song("play 60\nsleep 1\nif tick == 1\n  x = 1 / 0\nend"));
    expect(notices).toEqual([expect.stringMatching(/^c1, pass 2: /)]);
  });

  it("an overrunning code region (5.times in a 4-beat pass) is listed, so the bounce asks first", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = table;
    const source = "5.times do\n  play 60\n  sleep 1\nend";
    const oneBar = project([synthTrack("t1")], [region("c1", "t1", 0, 1, notePattern(1, []), { code: { source, valid: source, seed: 0 } })]);
    const notices = await transport.bounceNotices(oneBar);
    expect(notices).toEqual(["c1, pass 1: code lasts 5 beats, pass is 4 beats"]);
  });

  it("one problem over passes 1 to 4 is listed once, as a range of passes", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = table;
    const source = "5.times do\n  play 60\n  sleep 1\nend";
    const fourBars = project([synthTrack("t1")], [region("c1", "t1", 0, 4, notePattern(1, []), { code: { source, valid: source, seed: 0 } })]);
    const notices = await transport.bounceNotices(fourBars);
    expect(notices.length).toBe(1);
    expect(notices[0]).toMatch(/^c1, passes 1-4: code lasts 5 beats/);
  });

  it("is empty for a song without code regions, and never asks for the table", async () => {
    const { transport } = await freshEngine();
    const plain = project([synthTrack("t1")], [region("r1", "t1", 0, 1, notePattern(1, []))]);
    expect(await transport.bounceNotices(plain)).toEqual([]);
    expect(tauri.callsTo("random_table")).toHaveLength(0);
  });

  it("a table that cannot load is a notice naming the region, not a failure", async () => {
    const { transport } = await freshEngine();
    tauri.handlers.random_table = () => Promise.reject(new Error("random table missing (x)"));
    expect(await transport.bounceNotices(song("play rrand_i(40, 80)"))).toEqual(["c1: random table missing (x)"]);
  });
});

describe("bounceNotices waits in a bounded way", () => {
  it("a table that never answers makes the dialog's check fail after the wait", async () => {
    const { transport } = await freshEngine();
    const { vi } = await import("vitest");
    tauri.handlers.random_table = () => new Promise<number[]>(() => {});
    vi.useFakeTimers();
    try {
      const check = transport.bounceNotices(song("play rrand_i(40, 80)"));
      const failed = expect(check).rejects.toThrow(/did not load in time/);
      await vi.advanceTimersByTimeAsync(transport.TABLE_WAIT_MS);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a split code region plays on (task 7)", () => {
  it("the right half's timed notes are the whole region's notes after the cut, moved to start at its own bar 0", async () => {
    const { transport } = await freshEngine();
    const { randomTable } = await import("../code/randomTable");
    // A table that varies, so the pitches show which draws a half plays (the constant one hides it).
    tauri.handlers.random_table = () => Array.from({ length: STREAM_LENGTH }, (_, i) => ((i * 0.618) % 1));
    await randomTable.load();
    const code = { source: "4.times do\n  play rrand_i(40, 80)\n  sleep 1\nend", valid: "4.times do\n  play rrand_i(40, 80)\n  sleep 1\nend", seed: 7 };
    const whole = region("w", "t1", 0, 4, notePattern(1, []), { code });
    const right = region("r", "t1", 2, 2, notePattern(1, []), { code: { ...code, offsetBars: 2 } });
    const snap = transport.buildSnapshot(project([synthTrack("t1")], [whole, right]));
    const [w, r] = snap.tracks[0].regions;
    const afterCut = (w.timed ?? []).filter((t) => t.offsetBars >= 2).map((t) => [t.offsetBars - 2, t.note]);
    expect(r.timed?.map((t) => [t.offsetBars, t.note])).toEqual(afterCut);
    expect(afterCut.length).toBeGreaterThan(0);
  });
});
