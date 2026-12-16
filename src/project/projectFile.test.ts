import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FILE_EXT, FILE_VERSION, launchSongAction, openRefusal, parseProject, serializeProject, songNameFromPath } from "./projectFile";
import { makeDemoProject } from "./demo";

describe(".sonicx save / load", () => {
  it("round-trips the demo song exactly", () => {
    const demo = makeDemoProject();
    expect(parseProject(serializeProject(demo))).toEqual(demo);
  });
  it("writes the format, the current version and a timestamp", () => {
    const f = JSON.parse(serializeProject(makeDemoProject()));
    expect(f.format).toBe("sonicx");
    expect(f.version).toBe(FILE_VERSION);
    expect(Number.isNaN(Date.parse(f.savedAt))).toBe(false);
  });
  it("fills defaults for missing fields and drops regions of unknown tracks", () => {
    const p = parseProject(JSON.stringify({
      format: "sonicx", version: 1,
      project: { tracks: [{ id: "t1", kind: "sample" }], regions: [{ trackId: "t1", pattern: {} }, { trackId: "ghost", pattern: {} }] },
    }));
    expect(p.bpm).toBe(120);
    expect(p.timeSignature).toEqual([4, 4]);
    expect(p.tracks[0]).toMatchObject({ id: "t1", kind: "sample", sample: "bd_haus", volumeDb: -6, mute: false });
    expect(p.regions).toHaveLength(1);
    expect(p.regions[0].pattern.activeSteps).toHaveLength(16);
  });
  it("opens songs that used the old synth name \"bass\" (no such synthdef) as bass_foundation", () => {
    const p = parseProject(JSON.stringify({ format: "sonicx", version: 1, project: { tracks: [{ id: "t", kind: "synth", synth: "bass" }, { id: "u", kind: "synth", synth: "someday_synth" }] } }));
    expect(p.tracks[0].synth).toBe("bass_foundation");
    expect(p.tracks[1].synth).toBe("someday_synth"); // unknown names survive; the picker shows them as unknown
  });
  it("keeps a synth name that is an Object.prototype property as typed (not a built-in)", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const p = parseProject(JSON.stringify({ format: "sonicx", version: 1, project: { tracks: [{ id: "t", kind: "synth", synth: name }] } }));
      expect(p.tracks[0].synth).toBe(name);
    }
  });
  it("clamps tempo and region sizes to sane ranges", () => {
    const p = parseProject(JSON.stringify({ format: "sonicx", version: 1, project: { bpm: 9999, tracks: [{ id: "t" }], regions: [{ trackId: "t", lengthBars: 0, startBar: -3, pattern: {} }] } }));
    expect(p.bpm).toBe(300);
    expect([p.regions[0].startBar, p.regions[0].lengthBars]).toEqual([0, 0.25]);
  });
  it("refuses a song from a newer PiStudio", () => {
    expect(() => parseProject(JSON.stringify({ format: "sonicx", version: FILE_VERSION + 1, project: {} }))).toThrow(/newer PiStudio/);
  });
  it("explains bad files", () => {
    expect(() => parseProject("{oops")).toThrow(/not valid JSON/);
    expect(() => parseProject(JSON.stringify({ format: "other", project: {} }))).toThrow(/isn't a PiStudio song/);
  });
  it("names the song after the file", () => {
    expect(songNameFromPath("/Users/me/Songs/My Song.sonicx")).toBe("My Song");
    expect(songNameFromPath("/Users/me/Songs/My Song.pistudio")).toBe("My Song");
  });
  it("saves songs with the .pistudio extension", () => {
    expect(FILE_EXT).toBe("pistudio");
  });
  it("on launch: nothing to reopen, a refused old song is forgotten, a .pistudio song is opened", () => {
    expect(launchSongAction(null)).toBe("none");
    expect(launchSongAction("/Users/me/Songs/Old.sonicx")).toBe("forget");
    expect(launchSongAction("/Users/me/Songs/New.pistudio")).toBe("open");
  });
  it("opens only .pistudio files; an old .sonicx song gets a message saying so", () => {
    expect(openRefusal("/Users/me/Songs/My Song.pistudio")).toBeNull();
    expect(openRefusal("/Users/me/Songs/MY SONG.PISTUDIO")).toBeNull();
    expect(openRefusal("/Users/me/Songs/Old.sonicx")).toMatch(/older SonicX song.*\.sonicx/);
    expect(openRefusal("/Users/me/Songs/notes.txt")).toMatch(/only opens \.pistudio/);
    expect(openRefusal("/Users/me/Songs/noext")).toMatch(/only opens \.pistudio/);
  });
});

describe("saved files from every released version still open", () => {
  const dir = join(__dirname, "../../fixtures/sonicx");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sonicx"))) {
    it(f, () => {
      const p = parseProject(readFileSync(join(dir, f), "utf8"));
      expect(p.tracks.length).toBeGreaterThan(0);
      expect(p.regions.length).toBeGreaterThan(0);
    });
  }
});
