// @vitest-environment jsdom
// A code region that needs Sonic Pi's random table, and the installed Sonic Pi has none, is marked on the timeline.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CodeGhostPreview } from "./GhostNotes";
import { randomTable } from "../code/randomTable";
import { tauri } from "../test/tauri";
import { notePattern, region, synthTrack } from "../test/builders";

const MISSING = "Random functions need Sonic Pi installed on this Mac";
const codeRegion = (source: string) =>
  region("c1", "t1", 0, 2, notePattern(1, []), { code: { source, valid: source, seed: 0 } });

function mount(source: string) {
  return render(<CodeGhostPreview region={codeRegion(source)} track={synthTrack("t1")} beatsPerBar={4} lengthBars={2} widthPx={200} />);
}

describe("a region that needs the installed Sonic Pi's table is marked", () => {
  afterEach(cleanup);
  it("a region whose code draws numbers is marked when the table is missing", async () => {
    tauri.handlers.random_table = () => Promise.reject(new Error(MISSING));
    await randomTable.load().catch(() => {});
    mount("play rrand(60, 72)");
    expect(screen.getByText("Needs Sonic Pi").getAttribute("title")).toBe(MISSING);
  });

  it("a region whose code draws nothing is not marked", async () => {
    tauri.handlers.random_table = () => Promise.reject(new Error(MISSING));
    await randomTable.load().catch(() => {});
    mount("play 60\nsleep 1");
    expect(screen.queryByText("Needs Sonic Pi")).toBeNull();
  });
});
