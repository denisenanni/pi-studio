// The example song that ships with the code-region milestone (docs/examples/code-region.pistudio):
// it must load through the real parser and its code must expand to the notes it promises.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProject, PLAIN_VERSION } from "./projectFile";
import { expandRegion, clearExpansionCache } from "../code/expand";
import { STREAM_LENGTH } from "../code/random";

const text = readFileSync(new URL("../../docs/examples/code-region.pistudio", import.meta.url), "utf8");

describe("docs/examples/code-region.pistudio", () => {
  it("loads as a current-version song with one code region on a synth track", () => {
    const song = parseProject(text);
    expect(JSON.parse(text).version).toBe(PLAIN_VERSION);
    expect(song.tracks.map((t) => t.kind)).toEqual(["synth"]);
    expect(song.regions).toHaveLength(1);
    const r = song.regions[0];
    expect(r.code?.source).toBe(r.code?.valid);   // the saved code is the one that parsed
    expect(r.code?.source).toMatch(/rrand_i/);
  });

  it("expands to 4 passes of 8 notes, all inside the region, with no errors", () => {
    clearExpansionCache();
    const song = parseProject(text);
    const r = song.regions[0];
    const track = song.tracks.find((t) => t.id === r.trackId)!;
    const table = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 7919) % 10007) / 10007);
    const bpb = song.timeSignature[0];
    const exp = expandRegion({
      valid: r.code!.valid, seed: r.code!.seed, passBeats: r.pattern.bars * bpb, regionBeats: r.lengthBars * bpb,
      synth: track.synth, table,
    });
    expect(exp.status).toBe("ok");
    expect(exp.passErrors).toEqual([]);
    expect(exp.events).toHaveLength(32);
    expect(exp.events.every((e) => e.beat >= 0 && e.beat < r.lengthBars * bpb)).toBe(true);
  });
});
