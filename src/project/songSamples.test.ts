// Songs that use an imported sample: saved as version 4 with the sample's name and file name in
// `sampleMeta`. Songs without one stay at version 3, as before, so older builds open them.
import { describe, expect, it } from "vitest";
import { FILE_VERSION, PLAIN_VERSION, parseProject, serializeProject } from "./projectFile";
import { makeEmptyProject } from "./projectFile";
import type { Project } from "./types";

const USER_ID = "user:" + "ab".repeat(32);

function songWith(sample: string, meta?: Project["sampleMeta"]): Project {
  const p = makeEmptyProject();
  p.tracks = [{ ...p.tracks[0], id: "t1", kind: "sample", sample }];
  return meta ? { ...p, sampleMeta: meta } : p;
}

const saved = (p: Project) => JSON.parse(serializeProject(p));

describe("song format for imported samples", () => {
  it("a song without an imported sample is saved as version 3, with no sampleMeta", () => {
    const f = saved(songWith("bd_haus"));
    expect(f.version).toBe(PLAIN_VERSION);
    expect(f.project).not.toHaveProperty("sampleMeta");
  });

  it("a song that uses an imported sample is saved as version 4, with its name and file name", () => {
    const meta = { [USER_ID]: { name: "Kick one", fileName: "Kick one.wav" } };
    const p = songWith(USER_ID, meta);
    const f = saved(p);
    expect(f.version).toBe(FILE_VERSION);
    expect(FILE_VERSION).toBe(4);
    expect(f.project.sampleMeta).toEqual(meta);
    expect(f.project.tracks[0].sample).toBe(USER_ID);
  });

  it("round trip: the sample, its names and the track keep their values", () => {
    const meta = { [USER_ID]: { name: "Caffè loop", fileName: "Caffè loop.wav" } };
    const back = parseProject(serializeProject(songWith(USER_ID, meta)));
    expect(back.sampleMeta).toEqual(meta);
    expect(back.tracks[0].sample).toBe(USER_ID);
    expect(back.tracks[0].kind).toBe("sample");
  });

  it("an imported sample that no track uses is not written", () => {
    const meta = { [USER_ID]: { name: "Kick", fileName: "Kick.wav" } };
    const f = saved(songWith("bd_haus", meta));
    expect(f.version).toBe(PLAIN_VERSION);
    expect(f.project).not.toHaveProperty("sampleMeta");
  });

  it("a synth track's leftover sample name does not make a song version 4", () => {
    const p = songWith(USER_ID, { [USER_ID]: { name: "Kick", fileName: "Kick.wav" } });
    p.tracks[0].kind = "synth";
    expect(saved(p).version).toBe(PLAIN_VERSION);
  });

  it("malformed sampleMeta entries are dropped when the song is opened", () => {
    const text = JSON.stringify({
      format: "pistudio", version: 4, savedAt: "x",
      project: { ...makeEmptyProject(), sampleMeta: { [USER_ID]: { name: "Kick", fileName: "Kick.wav" }, bad: { name: 3 }, nul: null } },
    });
    expect(Object.keys(parseProject(text).sampleMeta ?? {})).toEqual([USER_ID]);
  });

  it("a file name that leaves the library folder, or is empty, is dropped; keys that are not imports are dropped too", () => {
    const text = JSON.stringify({
      format: "pistudio", version: 4, savedAt: "x",
      project: {
        ...makeEmptyProject(),
        sampleMeta: {
          [USER_ID]: { name: "Kick", fileName: "../../etc/x.wav" },
          ["user:" + "cd".repeat(32)]: { name: "Snare", fileName: "a/b.wav" },
          ["user:" + "ef".repeat(32)]: { name: "Hat", fileName: "" },
          bd_haus: { name: "Bass drum", fileName: "bd.wav" },
        },
      },
    });
    expect(parseProject(text).sampleMeta).toBeUndefined();
    const kept = parseProject(JSON.stringify({
      format: "pistudio", version: 4, savedAt: "x",
      project: { ...makeEmptyProject(), sampleMeta: { [USER_ID]: { name: "Kick", fileName: "Kick one.wav" }, bd_haus: { name: "x", fileName: "x.wav" } } },
    }));
    expect(kept.sampleMeta).toEqual({ [USER_ID]: { name: "Kick", fileName: "Kick one.wav" } });
  });

  it("a build that reads version 3 refuses a version 4 song as newer", () => {
    const text = serializeProject(songWith(USER_ID, { [USER_ID]: { name: "Kick", fileName: "Kick.wav" } }));
    expect(() => parseProject(text, PLAIN_VERSION)).toThrow(/newer PiStudio/);
  });
});
