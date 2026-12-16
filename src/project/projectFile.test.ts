import { describe, expect, it } from "vitest";
import { FILE_EXT, FILE_FORMAT, FILE_VERSION, launchSongAction, openRefusal, parseProject, serializeProject, songNameFromPath, withSongExt } from "./projectFile";
import { makeDemoProject } from "./demo";

describe(".pistudio save / load", () => {
  it("round-trips the demo song exactly", () => {
    const demo = makeDemoProject();
    expect(parseProject(serializeProject(demo))).toEqual(demo);
  });
  it("writes the format, the current version and a timestamp", () => {
    const f = JSON.parse(serializeProject(makeDemoProject()));
    expect(f.format).toBe("pistudio");
    expect(f.version).toBe(FILE_VERSION);
    expect(Number.isNaN(Date.parse(f.savedAt))).toBe(false);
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
