import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUDIO_EXTENSIONS, baseName, importErrorText } from "./importText";

describe("the audio formats the picker and the importer accept", () => {
  it("are WAV, AIFF, FLAC, MP3 and M4A", () => {
    expect([...AUDIO_EXTENSIONS]).toEqual(["wav", "wave", "aif", "aiff", "flac", "mp3", "m4a"]);
  });
  it("are the importer's list in src-tauri/src/samples.rs (read from the file, so the two cannot drift apart)", () => {
    const rust = readFileSync(resolve(__dirname, "../../src-tauri/src/samples.rs"), "utf8");
    const m = rust.match(/pub const EXTENSIONS: &\[&str\] = &\[([^\]]*)\];/);
    expect(m, "EXTENSIONS in samples.rs").not.toBeNull();
    const fromRust = [...m![1].matchAll(/"([a-z0-9]+)"/g)].map((x) => x[1]);
    expect(fromRust).toEqual([...AUDIO_EXTENSIONS]);
  });
});

describe("file names in messages", () => {
  it("baseName takes the last part of a path on either platform", () => {
    expect(baseName("/Users/me/Music/Kick.wav")).toBe("Kick.wav");
    expect(baseName("C:\\Samples\\Snare.aif")).toBe("Snare.aif");
  });
  it("an import error names the file and the reason", () => {
    expect(importErrorText("/x/loop.m4a", "could not read")).toBe("Could not import loop.m4a: could not read");
  });
});
