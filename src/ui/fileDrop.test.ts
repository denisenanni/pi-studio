// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { dragEventOf, dropZoneAt, handleFileDrop, type FileDropDeps } from "./fileDrop";
import { importErrorText } from "../project/importText";
import type { LibraryItem } from "./libraryDrag";

afterEach(() => { document.body.innerHTML = ""; });

describe("the drag events Tauri sends (macOS: points, Y from the webview's top, not scaled)", () => {
  // Recorded on Retina (scale 2) in the running app, 2026-12-27: a drop at this point was over the Tracks lanes.
  const recorded = { type: "drop", paths: ["/x/Mono tone.wav"], position: { x: 847, y: 287 } };
  it("at scale 2 the point is used as it is: it is already in CSS pixels", () => {
    expect(dragEventOf(recorded)).toEqual({ phase: "drop", paths: ["/x/Mono tone.wav"], x: 847, y: 287 });
  });
  it("at scale 1 the same recorded point is the same point", () => {
    expect(dragEventOf(recorded)).toEqual({ phase: "drop", paths: ["/x/Mono tone.wav"], x: 847, y: 287 });
  });
  it("enter and over carry their position; leave carries nothing", () => {
    expect(dragEventOf({ type: "over", position: { x: 902, y: 463 } })).toEqual({ phase: "over", paths: [], x: 902, y: 463 });
    expect(dragEventOf({ type: "enter", paths: ["/a.wav"], position: { x: 2, y: 4 } })).toEqual({ phase: "enter", paths: ["/a.wav"], x: 2, y: 4 });
    expect(dragEventOf({ type: "leave" })).toEqual({ phase: "leave", paths: [], x: 0, y: 0 });
  });
});

describe("which drop zone is under the pointer", () => {
  function zoneAt(el: Element | null) {
    document.elementFromPoint = () => el;
    return dropZoneAt(10, 10, document);
  }
  it("the Library and the Tracks lanes are the zones", () => {
    const lib = document.createElement("aside");
    lib.setAttribute("data-drop-zone", "library");
    const inner = document.createElement("div");
    lib.appendChild(inner);
    document.body.appendChild(lib);
    expect(zoneAt(inner)).toBe("library");
    const lanes = document.createElement("div");
    lanes.setAttribute("data-drop-zone", "tracks");
    document.body.appendChild(lanes);
    expect(zoneAt(lanes)).toBe("tracks");
  });
  it("anywhere else is no zone", () => {
    const other = document.createElement("div");
    document.body.appendChild(other);
    expect(zoneAt(other)).toBeNull();
    expect(zoneAt(null)).toBeNull();
  });
});

const LANDING = { row: 2, bar: 4, swap: false, trackId: null, fx: false, label: "Kick one" } as const;
const WHERE_TO_DROP = "Drop on a track name, the ruler or the space under the tracks.";

function deps(over: Partial<FileDropDeps> = {}) {
  const emitDrop = vi.fn<FileDropDeps["emitDrop"]>();
  const aim = vi.fn<FileDropDeps["aim"]>(() => ({ ...LANDING }));
  const message = vi.fn<FileDropDeps["message"]>();
  const d: FileDropDeps = { importPaths: vi.fn(async () => []), aim, emitDrop, message, songNow: () => 1, ...over };
  return { d, emitDrop, aim, message };
}
const entry = { id: "user:ab", name: "Kick one", file_name: "Kick one.wav", bytes: 1, facts: null };

describe("a file dropped on a zone", () => {
  it("on the Library: imported, and nothing is placed on a track", async () => {
    const { d, emitDrop, aim } = deps({ importPaths: vi.fn(async () => [entry]) });
    await handleFileDrop("library", ["/x/Kick one.wav"], { x: 5, y: 6 }, d);
    expect(d.importPaths).toHaveBeenCalledWith(["/x/Kick one.wav"]);
    expect(aim).not.toHaveBeenCalled();
    expect(emitDrop).not.toHaveBeenCalled();
  });

  it("on the Tracks lanes: placed as released, with the sample named by the library", async () => {
    const { d, emitDrop } = deps({ importPaths: vi.fn(async () => [entry]) });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 5, y: 6 }, d);
    const want: LibraryItem = { kind: "sample", name: "user:ab", label: "Kick one", fileName: "Kick one.wav" };
    expect(emitDrop).toHaveBeenCalledWith(want, LANDING);
  });

  it("where it lands is decided when released, not after the import: scrolling during a slow import does not move it", async () => {
    let spot: unknown = LANDING;
    const { d, emitDrop } = deps({
      aim: vi.fn(() => spot as never),
      importPaths: vi.fn(async () => { spot = { ...LANDING, row: 9, bar: 30 }; return [entry]; }),
    });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 5, y: 6 }, d);
    expect(emitDrop).toHaveBeenCalledWith(expect.anything(), LANDING);
    expect(d.aim).toHaveBeenCalledTimes(1);
    expect(d.aim).toHaveBeenCalledWith(5, 6);
  });

  it("on the Tracks lanes with two files: the first goes on a track, and the message says the other is in My samples", async () => {
    const second = { id: "user:cd", name: "Snare", file_name: "Snare.wav", bytes: 1, facts: null };
    const { d, emitDrop, message } = deps({ importPaths: vi.fn(async () => [entry, second]) });
    await handleFileDrop("tracks", ["/x/a.wav", "/x/b.wav"], { x: 1, y: 1 }, d);
    expect(emitDrop).toHaveBeenCalledTimes(1);
    expect(emitDrop.mock.calls[0][0].name).toBe("user:ab");
    expect(message).toHaveBeenCalledWith("Only the first file goes on a track; the others are in My samples.");
  });

  it("on the Tracks lanes where the drop is refused: imported, and the reason is shown", async () => {
    const { d, emitDrop, message } = deps({
      importPaths: vi.fn(async () => [entry]),
      aim: vi.fn(() => ({ refused: "Synth 1 has as many effects as it can take." })),
    });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 1, y: 1 }, d);
    expect(d.importPaths).toHaveBeenCalled();
    expect(emitDrop).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith("Synth 1 has as many effects as it can take.", true);
  });

  it("on the Tracks toolbar or the ruler corner (no place under it): imported, and told where to drop", async () => {
    const { d, emitDrop, message } = deps({ importPaths: vi.fn(async () => [entry]), aim: vi.fn(() => null) });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 1, y: 1 }, d);
    expect(emitDrop).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith(WHERE_TO_DROP, true);
  });

  it("the first of two files fails to import: the second is not placed, and the message does not say the first was", async () => {
    const { d, emitDrop, message } = deps({ importPaths: vi.fn(async () => [null, entry]) });
    await handleFileDrop("tracks", ["/x/broken.txt", "/x/Kick one.wav"], { x: 1, y: 1 }, d);
    expect(emitDrop).not.toHaveBeenCalled();
    expect(message).toHaveBeenLastCalledWith("Only the first file goes on a track, and it did not import, so nothing was placed.", true);
  });

  it("a song opened while the file imports: the file is in My samples, nothing is placed in the new song, and the user is told", async () => {
    let song = 1;
    const { d, emitDrop, message } = deps({
      songNow: () => song,
      importPaths: vi.fn(async () => { song = 2; return [entry]; }),
    });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 1, y: 1 }, d);
    expect(d.importPaths).toHaveBeenCalled();
    expect(emitDrop).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith("The sample is in My samples. Nothing was placed: another song is open.");
  });

  it("when placing fails: the error names the file", async () => {
    const { d, message } = deps({
      importPaths: vi.fn(async () => [entry]),
      emitDrop: vi.fn(() => { throw new Error("no track"); }),
    });
    await handleFileDrop("tracks", ["/x/Kick one.wav"], { x: 1, y: 1 }, d);
    expect(message).toHaveBeenCalledWith("Could not place Kick one.wav: Error: no track", true);
  });

  it("when the import itself throws: nothing is placed and the error names the file", async () => {
    const { d, emitDrop, message } = deps({ importPaths: vi.fn(async () => { throw new Error("disk full"); }) });
    await handleFileDrop("tracks", ["/x/bad.wav"], { x: 1, y: 1 }, d);
    expect(emitDrop).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith("Could not import bad.wav: Error: disk full", true);
  });

  it("outside both zones: nothing is imported and the user is told where to drop", async () => {
    const { d, emitDrop } = deps();
    await handleFileDrop(null, ["/x/a.wav"], { x: 1, y: 1 }, d);
    expect(d.importPaths).not.toHaveBeenCalled();
    expect(emitDrop).not.toHaveBeenCalled();
  });
});

describe("an import that fails", () => {
  it("says which file and why", () => {
    expect(importErrorText("/Users/me/Music/Bad.mp3", "MP3 is not supported yet")).toBe("Could not import Bad.mp3: MP3 is not supported yet");
  });
});
