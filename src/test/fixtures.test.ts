// Fixtures shared with the Rust tests (src-tauri/tests/fixtures): the demo song as a sequencer
// snapshot, built by the real buildSnapshot. If the frontend's snapshot shape or routing changes,
// this test fails until the fixture is regenerated: UPDATE_FIXTURES=1 npm test
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_SAMPLES, freshEngine, sentMessages } from "./engine";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "./builders";
import { makeDemoProject } from "../project/demo";

const DIR = join(__dirname, "../../src-tauri/tests/fixtures");

/** Track ids are random (Date.now based); give them stable names so the fixture is reproducible. */
function stable<T extends { tracks: { id: string }[] }>(snap: T): T {
  return { ...snap, tracks: snap.tracks.map((t, i) => ({ ...t, id: `track${i + 1}` })) };
}

function checkFixture(name: string, data: unknown) {
  const path = join(DIR, name);
  const text = JSON.stringify(data, null, 2) + "\n";
  if (process.env.UPDATE_FIXTURES || !existsSync(path)) writeFileSync(path, text);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(text));
}

describe("fixtures for the Rust sequencer tests", () => {
  it("demo song snapshot", async () => {
    const { transport } = await freshEngine();
    checkFixture("demo.snapshot.json", stable(transport.buildSnapshot(makeDemoProject())));
  });
  it("demo song snapshot with the metronome on", async () => {
    const { transport } = await freshEngine();
    checkFixture("demo-metronome.snapshot.json", stable(transport.buildSnapshot(makeDemoProject(), { metronome: true })));
  });
  it("audio golden song: mixer setup + snapshot + sample buffers", async () => {
    // 2 bars @120: kick on beats, closed hats on 8ths, a tb303 bassline. No noise-based synths,
    // so an offline render is deterministic.
    const song = project(
      [sampleTrack("kick", "bd_haus", { volumeDb: -4 }), sampleTrack("hats", "drum_cymbal_closed", { volumeDb: -12, pan: 0.2 }),
        synthTrack("bass", { synth: "tb303", volumeDb: -6, params: { cutoff: 80, release: 0.2 } })],
      [
        region("k", "kick", 0, 2, hitPattern(1, [0, 4, 8, 12])),
        region("h", "hats", 0, 2, hitPattern(1, [2, 6, 10, 14])),
        region("b", "bass", 0, 2, notePattern(1, [note(0, 36, 2), note(3, 36, 1), note(6, 39, 2), note(8, 36, 2), note(11, 43, 1), note(12, 41, 2), note(14, 39, 2)])),
      ],
      { cycle: { on: false, startBar: 0, endBar: 2 }, lengthBars: 2 },
    );
    const { transport } = await freshEngine();
    const snapshot = transport.buildSnapshot(song);
    const used = new Set(snapshot.tracks.map((t) => t.bufnum).filter((b) => b !== null));
    checkFixture("golden.song.json", {
      setup: sentMessages(),
      snapshot,
      samples: FAKE_SAMPLES.filter((s) => used.has(s.bufnum)).map((s) => ({ bufnum: s.bufnum, name: s.name })),
    });
  });
  it("bounce reverb song: a lead through a big reverb that rings on after the last bar", async () => {
    // 2 bars @120; the last note lasts to the very end, so the file must hold the reverb tail.
    const song = project(
      [synthTrack("lead", { synth: "saw", volumeDb: -6, params: { release: 0.3 },
        fxChain: [{ id: "rev", fxKey: "reverb", params: { room: 0.9, mix: 0.6 } }] })],
      [region("l", "lead", 0, 2, notePattern(2, [note(0, 60, 4), note(8, 64, 4), note(16, 67, 4), note(24, 72, 8)]))],
      { cycle: { on: false, startBar: 0, endBar: 2 }, lengthBars: 2 },
    );
    const { transport } = await freshEngine();
    const snapshot = transport.buildSnapshot(song); // sends the mixer + FX setup
    checkFixture("bounce-reverb.song.json", { setup: sentMessages(), snapshot, samples: [] });
  });
});
