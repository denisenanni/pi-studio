import { describe, expect, it, vi } from "vitest";
import { confirmAndDelete, openSongName, songName, songsUsing, type DeleteDeps } from "./libraryActions";
import { project, sampleTrack } from "../test/builders";

const ID = "user:abc";
const playing = (sample: string) => project([sampleTrack("k", sample)], []);
const silent = () => project([], []);

describe("the open song's name in the warning", () => {
  it("a song that has no file yet is named by its project name, not Untitled", () => {
    expect(openSongName(null, { ...silent(), name: "Stereo sample check" })).toBe("Stereo sample check");
  });
  it("a song with a file is named by the file", () => {
    expect(openSongName("/Users/me/Music/Trip.pistudio", { ...silent(), name: "Other" })).toBe("Trip");
  });
  it("a song with no name and no file is Untitled", () => {
    expect(openSongName(null, { ...silent(), name: "" })).toBe("Untitled");
  });
});

describe("songsUsing: the songs that play a sample", () => {
  it("names the open song and the recent songs that play it, and skips the rest", async () => {
    const reads: Record<string, ReturnType<typeof playing> | null> = {
      "/s/a.pistudio": playing(ID),
      "/s/b.pistudio": silent(),
      "/s/c.pistudio": null, // could not be read
    };
    const usage = await songsUsing(ID, { name: "Open song", project: playing(ID), path: "/s/open.pistudio" },
      ["/s/a.pistudio", "/s/b.pistudio", "/s/c.pistudio"], async (p) => reads[p] ?? null);
    expect(usage).toEqual({ names: ["Open song (open)", "a"], openUses: true, unchecked: 1 });
  });

  it("does not count the open song twice when it is also in the recent list", async () => {
    const read = vi.fn(async () => playing(ID));
    const usage = await songsUsing(ID, { name: "Open", project: silent(), path: "/s/open.pistudio" }, ["/s/open.pistudio"], read);
    expect(read).not.toHaveBeenCalled();
    expect(usage.names).toEqual([]);
  });

  it("a song's name is its file name without the folder and the extension", () => {
    expect(songName("/Users/me/Music/Trip.pistudio")).toBe("Trip");
    expect(songName("C:\\songs\\Loop.PISTUDIO")).toBe("Loop");
  });
});

function deps(over: Partial<DeleteDeps> = {}, answer = "delete") {
  const calls: string[] = [];
  const d: DeleteDeps = {
    usage: vi.fn(async () => ({ names: [], openUses: false, unchecked: 0 })),
    ask: vi.fn(async () => answer),
    stopHits: vi.fn(() => { calls.push("stop"); }),
    deleteSample: vi.fn(async () => { calls.push("delete"); return "Kick one"; }),
    forget: vi.fn(() => { calls.push("forget"); }),
    refresh: vi.fn(async () => null),
    message: vi.fn(),
    ...over,
  };
  return { d, calls };
}

describe("confirmAndDelete", () => {
  it("names the songs that use the sample in the warning", async () => {
    const { d } = deps({ usage: async () => ({ names: ["Trip (open)", "Loop"], openUses: true, unchecked: 0 }) });
    await confirmAndDelete(ID, "Kick one", d);
    const req = vi.mocked(d.ask).mock.calls[0][0];
    expect(req.list).toEqual(["Trip (open)", "Loop"]);
    expect(req.body).toMatch(/Kick one.*Move to the Trash|Its file moves to the Trash/);
  });

  it("says so when no open or recent song uses it, and when recent songs were not read", async () => {
    const { d } = deps({ usage: async () => ({ names: [], openUses: false, unchecked: 2 }) });
    await confirmAndDelete(ID, "Kick one", d);
    const req = vi.mocked(d.ask).mock.calls[0][0];
    expect(req.body).toMatch(/No open or recent song uses it/);
    expect(req.body).toMatch(/2 recent songs could not be read/);
    expect(req.list).toBeUndefined();
  });

  it("cancelled: nothing stops, nothing is deleted", async () => {
    const { d, calls } = deps({ usage: async () => ({ names: ["Trip (open)"], openUses: true, unchecked: 0 }) }, "cancel");
    expect(await confirmAndDelete(ID, "Kick one", d)).toBe(false);
    expect(calls).toEqual([]);
    expect(d.deleteSample).not.toHaveBeenCalled();
  });

  it("when the open song plays it, its hits stop before the sample is deleted", async () => {
    const { d, calls } = deps({ usage: async () => ({ names: ["Trip (open)"], openUses: true, unchecked: 0 }) });
    expect(await confirmAndDelete(ID, "Kick one", d)).toBe(true);
    expect(calls).toEqual(["stop", "delete", "forget"]);
    expect(d.message).toHaveBeenLastCalledWith("Deleted Kick one. Its file is in the Trash.");
  });

  it("a song that does not play it: nothing stops, the sample goes", async () => {
    const { d, calls } = deps();
    expect(await confirmAndDelete(ID, "Kick one", d)).toBe(true);
    expect(calls).toEqual(["delete", "forget"]);
    expect(d.refresh).toHaveBeenCalled();
  });

  it("a delete that fails says why, forgets nothing, and reports the error", async () => {
    const { d } = deps({ deleteSample: async () => { throw new Error("could not move it to the Trash"); } });
    expect(await confirmAndDelete(ID, "Kick one", d)).toBe(false);
    expect(d.forget).not.toHaveBeenCalled();
    expect(d.message).toHaveBeenCalledWith("Could not delete Kick one: could not move it to the Trash", true);
  });

  it("only an imported sample can be deleted from the library", async () => {
    const { d } = deps();
    await expect(confirmAndDelete("bd_haus", "bd_haus", d)).rejects.toThrow(/not an imported sample/);
    expect(d.ask).not.toHaveBeenCalled();
  });
});
