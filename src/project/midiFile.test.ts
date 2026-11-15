import { describe, expect, it } from "vitest";
import { exportMidi, gmNoteForSample, importMidi } from "./midiFile";
import { expand } from "./takes";
import { hitPattern, note, notePattern, project, region, sampleTrack, synthTrack } from "../test/builders";

const song = () => project(
  [synthTrack("Lead", { name: "Lead" }), sampleTrack("Kick", "bd_haus", { name: "Kick" }), sampleTrack("Hats", "drum_cymbal_closed", { name: "Hats" })],
  [
    region("r1", "Lead", 0, 2, notePattern(1, [note(0, 60, 4, 0.5), note(4, 64, 2, 1), note(12, 67, 4, 0.75)])),
    region("r2", "Kick", 0, 2, hitPattern(1, [0, 8])),
    region("r3", "Hats", 1, 1, hitPattern(1, [2, 6, 10, 14])),
  ],
  { bpm: 96, timeSignature: [3, 4] },
);
const empty = () => project([], []);
/** Absolute (bar, note, length in bars, velocity) of every note a set of regions plays. */
const playedNotes = (rs: ReturnType<typeof song>["regions"]): number[][] =>
  rs.flatMap(expand).flatMap((e) => (e.kind === "note" ? [[e.at, e.note, +e.dur.toFixed(4), e.velocity]] : []))
    .sort((a, b) => a[0] - b[0]);

describe("MIDI export → import round trip", () => {
  const imported = () => importMidi(exportMidi(song()), empty(), "song.mid");

  it("keeps tempo and time signature (into an empty song)", () => {
    const r = imported();
    expect(r.bpm).toBe(96);
    expect(r.timeSignature).toEqual([3, 4]);
  });
  it("keeps every melodic note's position, pitch, length and velocity", () => {
    const r = imported();
    const lead = r.tracks.find((t) => t.kind === "synth")!;
    expect(lead.name).toBe("Lead");
    // velocity goes through 0–127 and back
    const back = playedNotes(r.regions.filter((g) => g.trackId === lead.id)).map((n) => [n[0], n[1], n[2], Math.round(n[3] * 100) / 100]);
    expect(back).toEqual(playedNotes(song().regions.filter((g) => g.trackId === "Lead")));
  });
  it("sends drums through channel 10 and maps them back to drum sample tracks", () => {
    const r = imported();
    const drums = r.tracks.filter((t) => t.kind === "sample").map((t) => t.sample).sort();
    expect(drums).toEqual(["bd_haus", "drum_cymbal_closed"]);
    const hats = r.tracks.find((t) => t.sample === "drum_cymbal_closed")!;
    const hits = r.regions.filter((g) => g.trackId === hats.id).flatMap(expand).map((e) => e.at);
    expect(hits).toEqual([1 + 2 / 16, 1 + 6 / 16, 1 + 10 / 16, 1 + 14 / 16]); // bars
  });
  it("into a song that already has regions, keeps that song's tempo", () => {
    const r = importMidi(exportMidi(song()), song(), "song.mid");
    expect(r.bpm).toBeNull();
    expect(r.timeSignature).toBeNull();
  });
  it("rejects a file with no notes", () => {
    expect(() => importMidi(exportMidi(empty()), empty(), "x.mid")).toThrow(/no notes/);
  });
  it("starts with a valid SMF type-1 header at 480 PPQ", () => {
    const b = exportMidi(song());
    expect(String.fromCharCode(...b.slice(0, 4))).toBe("MThd");
    expect([b[9], (b[12] << 8) | b[13]]).toEqual([1, 480]); // format 1, division
  });
});

/** A minimal hand-built SMF (format 0, 480 PPQ): one 1/4 note-on/off pair per [status, note]. */
function smf(events: [number, number][]): Uint8Array {
  const body: number[] = [];
  for (const [status, n] of events) body.push(0x00, status, n, 100, 0x83, 0x60, status & 0xef, n, 0); // on, then off after 480 ticks
  body.push(0x00, 0xff, 0x2f, 0x00);
  const len = [(body.length >>> 24) & 255, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255];
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, ...len, ...body]);
}

describe("MIDI channel 10 = General MIDI drums", () => {
  it("exports drum tracks as note-ons on channel 10 (status 0x99) with GM notes", () => {
    const b = Array.from(exportMidi(song()));
    const onsCh10 = b.flatMap((x, i) => (x === 0x99 && b[i + 2] > 0 ? [b[i + 1]] : []));
    expect(new Set(onsCh10)).toEqual(new Set([36, 42])); // kick, closed hat
  });
  it("imports channel-10 notes as drum sample tracks and other channels as synth tracks", () => {
    const r = importMidi(smf([[0x99, 42], [0x90, 60]]), empty(), "hand.mid");
    expect(r.tracks.map((t) => [t.kind, t.kind === "sample" ? t.sample : t.synth]).sort()).toEqual([["sample", "drum_cymbal_closed"], ["synth", "rhodey"]]);
  });
});

describe("GM drum mapping", () => {
  it.each([["bd_haus", 36], ["drum_cymbal_closed", 42], ["sn_dolf", 38], ["drum_cymbal_open", 46], ["ambi_choir", null]])("%s → %s", (s, n) => {
    expect(gmNoteForSample(s)).toBe(n);
  });
});
