import { describe, expect, it } from "vitest";
import { reducer, type StoreState } from "./store";
import { project, sampleTrack } from "../test/builders";

const ID = "user:abc";
const meta = { name: "Kick one", fileName: "Kick one.wav" };
const start = (p = project([sampleTrack("k", ID)], [])): StoreState =>
  ({ project: p, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] });

describe("the song's name for an imported sample", () => {
  it("setSampleMeta keeps the name with the song and is not an undo step", () => {
    const s = reducer(start(), { type: "setSampleMeta", id: ID, meta });
    expect(s.project.sampleMeta).toEqual({ [ID]: meta });
    expect(s.undo).toHaveLength(0);
  });

  it("renameSample changes the name a song shows, and is one undo step", () => {
    const withMeta = reducer(start(), { type: "setSampleMeta", id: ID, meta });
    const renamed = reducer(withMeta, { type: "renameSample", id: ID, name: "Kick two", fileName: "Kick one.wav" });
    expect(renamed.project.sampleMeta?.[ID]).toEqual({ name: "Kick two", fileName: "Kick one.wav" });
    expect(renamed.undo).toHaveLength(1);
    const undone = reducer(renamed, { type: "undo" });
    expect(undone.project.sampleMeta?.[ID]?.name).toBe("Kick one");
  });

  it("renaming to the name the song already has is not an undo step", () => {
    const withMeta = reducer(start(), { type: "setSampleMeta", id: ID, meta });
    expect(reducer(withMeta, { type: "renameSample", id: ID, name: "Kick one", fileName: "Kick one.wav" })).toBe(withMeta);
  });

  it("a rename of a sample no track of the song plays changes nothing", () => {
    const s = start(project([], []));
    expect(reducer(s, { type: "renameSample", id: ID, name: "Kick two", fileName: "Kick one.wav" })).toBe(s);
  });

  it("a song whose track plays the sample, with no stored name yet, takes the rename", () => {
    const s = reducer(start(), { type: "renameSample", id: ID, name: "Kick two", fileName: "Kick one.wav" });
    expect(s.project.sampleMeta?.[ID]).toEqual({ name: "Kick two", fileName: "Kick one.wav" });
  });
});
