import { describe, expect, it } from "vitest";
import { reducer, type StoreState } from "./store";
import { missingFileName, relinkAction } from "./relink";
import { parseProject, serializeProject } from "./projectFile";
import { project, sampleTrack } from "../test/builders";
import type { LibrarySample } from "../engine/libraryApi";

const OLD = "user:old";
const NEW = "user:new";
const meta = { name: "Kick one", fileName: "Kick one.wav" };
const none = new Set<string>();
const start = (p = project([sampleTrack("a", OLD), sampleTrack("b", OLD), sampleTrack("c", "bd_haus")], [])): StoreState =>
  ({ project: p, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] });
const picked: LibrarySample = { id: NEW, name: "Kick two", file_name: "Kick two.wav", bytes: 10, facts: null };

describe("a sample the song uses that is not in the library", () => {
  it("is missing, and the notice names the file the song was saved with", () => {
    const p = { ...project([sampleTrack("a", OLD)], []), sampleMeta: { [OLD]: meta } };
    expect(missingFileName(p.tracks[0], p, none)).toBe("Kick one.wav");
  });
  it("without a stored file name, the notice still says it is a sample", () => {
    const p = project([sampleTrack("a", OLD)], []);
    expect(missingFileName(p.tracks[0], p, none)).toBe("This sample");
  });
  it("is not missing when the library has it, nor when it is a bundled sample", () => {
    const p = project([sampleTrack("a", OLD), sampleTrack("c", "bd_haus")], []);
    expect(missingFileName(p.tracks[0], p, new Set([OLD]))).toBeNull();
    expect(missingFileName(p.tracks[1], p, none)).toBeNull();
  });
});

describe("locating a missing sample", () => {
  it("is one relink action to the picked sample; picking the same content changes nothing", () => {
    expect(relinkAction(OLD, picked)).toEqual({ type: "relinkSample", from: OLD, to: NEW, name: "Kick two", fileName: "Kick two.wav" });
    expect(relinkAction(OLD, { ...picked, id: OLD })).toBeNull();
  });

  it("retargets every track that plays the missing sample, and no other track", () => {
    const s = reducer(start(), relinkAction(OLD, picked)!);
    expect(s.project.tracks.map((t) => t.sample)).toEqual([NEW, NEW, "bd_haus"]);
    expect(s.project.sampleMeta?.[NEW]).toEqual({ name: "Kick two", fileName: "Kick two.wav" });
  });

  it("is one undo step: undo puts every track back on the missing sample", () => {
    const relinked = reducer(start(), relinkAction(OLD, picked)!);
    expect(relinked.undo).toHaveLength(1);
    const undone = reducer(relinked, { type: "undo" });
    expect(undone.project.tracks.map((t) => t.sample)).toEqual([OLD, OLD, "bd_haus"]);
  });

  it("relinking a sample no track plays changes nothing", () => {
    const s = start();
    expect(reducer(s, { type: "relinkSample", from: "user:none", to: NEW, name: "x", fileName: "x.wav" })).toBe(s);
  });
});

describe("a missing reference survives saving and reopening", () => {
  it("the track keeps the missing sample and the file name it was saved with", () => {
    const p = { ...project([sampleTrack("a", OLD)], []), sampleMeta: { [OLD]: meta } };
    const again = parseProject(serializeProject(p));
    expect(again.tracks[0].sample).toBe(OLD);
    expect(again.sampleMeta?.[OLD]).toEqual(meta);
    expect(missingFileName(again.tracks[0], again, none)).toBe("Kick one.wav");
  });
});
