import { describe, expect, it } from "vitest";
import { FILE_EXT, FILE_FORMAT, FILE_VERSION, PLAIN_VERSION, launchSongAction, openRefusal, parseProject, serializeProject, songNameFromPath, withSongExt } from "./projectFile";
import { makeDemoProject } from "./demo";

describe(".pistudio save / load", () => {
  it("round-trips the demo song exactly", () => {
    const demo = makeDemoProject();
    expect(parseProject(serializeProject(demo))).toEqual(demo);
  });
  it("writes the format, the plain version and a timestamp", () => {
    const f = JSON.parse(serializeProject(makeDemoProject()));
    expect(f.format).toBe("pistudio");
    expect(f.version).toBe(PLAIN_VERSION);
    expect(Number.isNaN(Date.parse(f.savedAt))).toBe(false);
  });
  it("round-trips a code region: its source, last valid code and seed", () => {
    const p = makeDemoProject();
    const track = p.tracks[0];
    p.regions.push({
      id: "code1", trackId: track.id, name: "Code", startBar: 2, lengthBars: 2,
      pattern: { steps: 16, bars: 1, notes: [], activeSteps: Array(16).fill(false), stepParams: {}, stepRrandParams: {}, repeatGroups: [] },
      code: { source: "play 60\nsleep 0.5 # half-typed", valid: "play 60\nsleep 0.5", seed: 4242 },
    });
    expect(parseProject(serializeProject(p)).regions.find((r) => r.id === "code1")?.code).toEqual(
      { source: "play 60\nsleep 0.5 # half-typed", valid: "play 60\nsleep 0.5", seed: 4242 },
    );
  });
  it("opens a code region that was never valid (valid is null) and clamps a bad seed to 0", () => {
    const p = parseProject(JSON.stringify({ format: FILE_FORMAT, version: 2, project: { tracks: [{ id: "t" }], regions: [
      { trackId: "t", pattern: {}, code: { source: "play", valid: null, seed: -3 } },
      { trackId: "t", pattern: {}, code: { source: "x", valid: 7, seed: 1.5 } },
    ] } }));
    expect(p.regions[0].code).toEqual({ source: "play", valid: null, seed: 0 });
    expect(p.regions[1].code).toEqual({ source: "x", valid: null, seed: 0 });
  });
  it("a code block without a source string is dropped; its region stays a normal region, and other code survives", () => {
    const p = parseProject(JSON.stringify({ format: FILE_FORMAT, version: 2, project: { tracks: [{ id: "t" }], regions: [
      { id: "bad", trackId: "t", pattern: {}, code: { valid: "play 60" } },
      { id: "good", trackId: "t", pattern: {}, code: { source: "play 62", valid: "play 62", seed: 9 } },
    ] } }));
    expect(p.regions).toHaveLength(2);
    expect(p.regions[0].code).toBeUndefined();
    expect(p.regions[1].code).toEqual({ source: "play 62", valid: "play 62", seed: 9 });
  });
  it("the newest version is 4, and a build that only reads version 2 refuses a version 3 song", () => {
    expect(FILE_VERSION).toBe(4);
    expect(() => parseProject(serializeProject(makeDemoProject()), 2)).toThrow(/newer PiStudio/);
  });
  it("keeps a split's offset: the right half's code starts that many bars in, and it is saved", () => {
    const p = makeDemoProject();
    const track = p.tracks[0];
    p.regions.push({
      id: "right", trackId: track.id, name: "Code", startBar: 2, lengthBars: 2,
      pattern: { steps: 16, bars: 1, notes: [], activeSteps: Array(16).fill(false), stepParams: {}, stepRrandParams: {}, repeatGroups: [] },
      code: { source: "play 60", valid: "play 60", seed: 4, offsetBars: 1.5 },
    });
    expect(parseProject(serializeProject(p)).regions.find((r) => r.id === "right")?.code?.offsetBars).toBe(1.5);
  });
  it("a version 2 song still opens: its code regions have no offset (they start at the beginning)", () => {
    const text = JSON.stringify({ format: FILE_FORMAT, version: 2, project: { tracks: [{ id: "t" }], regions: [
      { id: "r", trackId: "t", startBar: 0, lengthBars: 1, pattern: {}, code: { source: "play 60", valid: "play 60", seed: 1 } },
    ] } });
    expect(parseProject(text).regions[0].code?.offsetBars).toBeUndefined();
  });
  it("fills defaults for missing fields and drops regions of unknown tracks", () => {
    const p = parseProject(JSON.stringify({
      format: FILE_FORMAT, version: 1,
      project: { tracks: [{ id: "t1", kind: "sample" }], regions: [{ trackId: "t1", pattern: {} }, { trackId: "ghost", pattern: {} }] },
    }));
    expect(p.bpm).toBe(120);
    expect(p.timeSignature).toEqual([4, 4]);
    expect(p.tracks[0]).toMatchObject({ id: "t1", kind: "sample", sample: "bd_haus", volumeDb: -6, mute: false });
    expect(p.regions).toHaveLength(1);
    expect(p.regions[0].pattern.activeSteps).toHaveLength(16);
  });
  it("opens songs that used the old synth name \"bass\" (no such synthdef) as bass_foundation", () => {
    const p = parseProject(JSON.stringify({ format: FILE_FORMAT, version: 1, project: { tracks: [{ id: "t", kind: "synth", synth: "bass" }, { id: "u", kind: "synth", synth: "someday_synth" }] } }));
    expect(p.tracks[0].synth).toBe("bass_foundation");
    expect(p.tracks[1].synth).toBe("someday_synth"); // unknown names survive; the picker shows them as unknown
  });
  it("keeps a synth name that is an Object.prototype property as typed (not a built-in)", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const p = parseProject(JSON.stringify({ format: FILE_FORMAT, version: 1, project: { tracks: [{ id: "t", kind: "synth", synth: name }] } }));
      expect(p.tracks[0].synth).toBe(name);
    }
  });
  it("clamps tempo and region sizes to sane ranges", () => {
    const p = parseProject(JSON.stringify({ format: FILE_FORMAT, version: 1, project: { bpm: 9999, tracks: [{ id: "t" }], regions: [{ trackId: "t", lengthBars: 0, startBar: -3, pattern: {} }] } }));
    expect(p.bpm).toBe(300);
    expect([p.regions[0].startBar, p.regions[0].lengthBars]).toEqual([0, 0.25]);
  });
  it("refuses a song from a newer PiStudio", () => {
    expect(() => parseProject(JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION + 1, project: {} }))).toThrow(/newer PiStudio/);
  });
  it("explains bad files", () => {
    expect(() => parseProject("{oops")).toThrow(/not valid JSON/);
    expect(() => parseProject(JSON.stringify({ format: "other", project: {} }))).toThrow(/isn't a PiStudio song/);
  });
  it("names the song after the file", () => {
    expect(songNameFromPath("/Users/me/Songs/My Song.pistudio")).toBe("My Song");
  });
  it("saves songs with the .pistudio extension", () => {
    expect(FILE_EXT).toBe("pistudio");
  });
  it("on launch: nothing to reopen, a song that can't be opened is forgotten, a .pistudio song is opened", () => {
    expect(launchSongAction(null)).toBe("none");
    expect(launchSongAction("/Users/me/Songs/Old.txt")).toBe("forget");
    expect(launchSongAction("/Users/me/Songs/New.pistudio")).toBe("open");
  });
  it("refuses a file named only .pistudio (no song name)", () => {
    expect(openRefusal("/Users/me/Songs/.pistudio")).not.toBeNull();
  });
  it("adds .pistudio when saving unless the name already ends in it, in any case", () => {
    expect(withSongExt("/Users/me/Songs/My Song")).toBe("/Users/me/Songs/My Song.pistudio");
    expect(withSongExt("/Users/me/Songs/My Song.PISTUDIO")).toBe("/Users/me/Songs/My Song.PISTUDIO");
    expect(withSongExt("/Users/me/Songs/My Song.txt")).toBe("/Users/me/Songs/My Song.txt.pistudio");
  });
  it("opens only .pistudio files; anything else gets a message saying so", () => {
    expect(openRefusal("/Users/me/Songs/My Song.pistudio")).toBeNull();
    expect(openRefusal("/Users/me/Songs/MY SONG.PISTUDIO")).toBeNull();
    expect(openRefusal("/Users/me/Songs/notes.txt")).toMatch(/only opens \.pistudio/);
    expect(openRefusal("/Users/me/Songs/noext")).toMatch(/only opens \.pistudio/);
  });
});
