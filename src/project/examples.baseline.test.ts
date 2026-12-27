// The shipped example songs must save, export and play exactly as they did when the fixture was made.
// A change to the song format, the exporter or the snapshot shows up here as a changed hash.
// To re-record after an intended change: PISTUDIO_WRITE_BASELINE=1 npx vitest run src/project/examples.baseline.test.ts
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProject, serializeProject } from "./projectFile";
import { exportRb } from "./exportRb";
import { buildSnapshot } from "../engine/transport";

const dir = new URL("../../docs/examples/", import.meta.url);
const fixtureUrl = new URL("./examples.baseline.json", import.meta.url);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The three outputs for one example song. `savedAt` is the only thing that changes between saves. */
export function fingerprint(text: string): { save: string; rb: string; snapshot: string } {
  const song = parseProject(text);
  const saved = serializeProject(song).replace(/"savedAt": "[^"]*"/, '"savedAt": "-"');
  return {
    save: sha(saved),
    rb: sha(exportRb(song)),
    snapshot: sha(JSON.stringify(buildSnapshot(song))),
  };
}

function songs(): string[] {
  return readdirSync(dir).filter((f) => f.endsWith(".pistudio")).sort();
}

describe("docs/examples songs", () => {
  it("save, export and play as the recorded baseline", () => {
    const now = Object.fromEntries(songs().map((f) => [f, fingerprint(readFileSync(new URL(f, dir), "utf8"))]));
    if (process.env.PISTUDIO_WRITE_BASELINE) {
      writeFileSync(fixtureUrl, JSON.stringify(now, null, 2) + "\n");
    }
    const recorded = JSON.parse(readFileSync(fixtureUrl, "utf8"));
    expect(Object.keys(now)).toEqual(Object.keys(recorded));
    expect(now).toEqual(recorded);
  });
});
