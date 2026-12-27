// Sample lines in the Sonic Pi export: a user sample plays its library file (the WAV PiStudio plays, also for a
// converted MP3), written as a single-quoted Ruby string. The strings are checked with the real Ruby on this Mac.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { exportRb, rbString } from "./exportRb";
import { exportRbFlow } from "./exportFlows";
import { hitPattern, project, region, sampleTrack } from "../test/builders";
import type { Project } from "./types";

const ID = "user:" + "ab".repeat(32);
const hasRuby = spawnSync("ruby", ["-v"]).status === 0;

/** A song with one user sample track (named by its sample meta) and one bundled sample track. */
function song(): Project {
  return {
    ...project([sampleTrack("u", ID), sampleTrack("b", "bd_haus")], [
      region("ru", "u", 0, 1, hitPattern(1, [0, 4])),
      region("rb", "b", 0, 1, hitPattern(1, [0])),
    ]),
    sampleMeta: { [ID]: { name: "Caffè loop", fileName: "Caffè loop.wav" } },
  };
}

describe("rbString: a single-quoted Ruby string", () => {
  const tricky = [
    "/Users/me/Music/Caffè loop.wav",
    "/Users/me/a b.wav",
    "/x/it's here.wav",
    "/x/back\\slash.wav",
    "/x/#{not_interpolated}.wav",
    "/x/say \"hi\".wav",
    "/x/Ångström ß 日本.wav",
  ];
  it("is the path with \\ and ' escaped, and nothing else", () => {
    expect(rbString("/x/it's.wav")).toBe("'/x/it\\'s.wav'");
    expect(rbString("/x/a\\b.wav")).toBe("'/x/a\\\\b.wav'");
    expect(rbString("/x/#{y}.wav")).toBe("'/x/#{y}.wav'");
  });
  it.skipIf(!hasRuby)("reads back from real Ruby as the same path, for each tricky path", () => {
    for (const p of tricky) {
      const r = spawnSync("ruby", ["-e", `STDOUT.write(${rbString(p)})`], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(p);
    }
  });
});

describe("exportRb: a user sample plays its library file", () => {
  it("the sample line is the full path, single-quoted; a bundled sample keeps its symbol", () => {
    const rb = exportRb(song(), undefined, new Map([[ID, "/Users/me/Library/samples/ab/Caffè loop.wav"]]));
    expect(rb).toContain("sample '/Users/me/Library/samples/ab/Caffè loop.wav'");
    expect(rb).toContain("sample :bd_haus");
    expect(rb).not.toMatch(/sample :user/);
  });
  it("the header says the song only runs on this Mac", () => {
    const rb = exportRb(song(), undefined, new Map([[ID, "/x/Caffè loop.wav"]]));
    expect(rb).toMatch(/only runs on this Mac/);
  });
  it("a song with no user sample has no such header line", () => {
    const rb = exportRb(project([sampleTrack("b", "bd_haus")], []));
    expect(rb).not.toMatch(/only runs on this Mac/);
  });
  it.skipIf(!hasRuby)("the whole program is valid Ruby (ruby -c) with awkward characters in the path", () => {
    const dir = mkdtempSync(join(tmpdir(), "rb-syntax-"));
    const file = join(dir, "song.rb");
    writeFileSync(file, exportRb(song(), undefined, new Map([[ID, "/x/it's #{a} \\ Caffè.wav"]])));
    const r = spawnSync("ruby", ["-c", file], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });
});

describe("exportRbFlow: a missing sample file and the Mac-only warning", () => {
  function deps(paths: Map<string, string | null>, answer = "Continue") {
    const ask = vi.fn(async (_text: string, _opts: unknown) => answer);
    const pickPath = vi.fn(async () => "/work/song.rb");
    const write = vi.fn(async (_path: string, _text: string) => {});
    const onMessage = vi.fn();
    return { d: { project: song(), table: { status: "idle" as const }, ask, pickPath, write, onMessage, samplePaths: async () => paths }, ask, pickPath, write, onMessage };
  }

  it("a missing sample file refuses the export, names the track, and writes nothing", async () => {
    const { d, ask, pickPath, write } = deps(new Map([[ID, null]]));
    await exportRbFlow(d);
    expect(write).not.toHaveBeenCalled();
    expect(pickPath).not.toHaveBeenCalled();
    expect(ask.mock.calls[0][0]).toMatch(/Caffè loop\.wav.*missing/s);
    expect(ask.mock.calls[0][0]).toMatch(/Track "[^"]+" plays Caffè loop\.wav, which is not in My samples/);
  });

  it("with the sample found, the user is warned first that it only runs on this Mac; Cancel writes nothing", async () => {
    const { d, ask, pickPath, write } = deps(new Map([[ID, "/x/Caffè loop.wav"]]), "Cancel");
    await exportRbFlow(d);
    expect(ask.mock.calls.some((c) => /only runs on this Mac/.test(c[0]))).toBe(true);
    expect(pickPath).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("with the sample found and Continue, the file is written with the library path", async () => {
    const { d, write } = deps(new Map([[ID, "/x/Caffè loop.wav"]]), "Continue");
    await exportRbFlow(d);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1]).toContain("sample '/x/Caffè loop.wav'");
  });
});
