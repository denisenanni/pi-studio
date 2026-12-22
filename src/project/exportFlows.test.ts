import { describe, expect, it, vi } from "vitest";
import { exportWithWarning } from "./exportFlows";
import { notePattern, project, region, synthTrack } from "../test/builders";

const withCode = project([synthTrack("t1")], [region("c", "t1", 0, 1, notePattern(1, []), { name: "Lead", code: { source: "play 60", valid: "play 60", seed: 1 } })]);
const plain = project([synthTrack("t1")], [region("r", "t1", 0, 1, notePattern(1, []))]);

function flow(over: Partial<Parameters<typeof exportWithWarning>[0]> = {}) {
  const d = {
    project: withCode,
    title: "Export as MIDI File",
    sentence: (n: number) => (n === 1 ? "The MIDI export does not include this code region" : "The MIDI export does not include these code regions"),
    ask: vi.fn(async () => "Continue"),
    pickPath: vi.fn(async () => "/x/song.mid"),
    write: vi.fn(async () => {}),
    onMessage: vi.fn(),
    ...over,
  };
  return d;
}

describe("exportWithWarning", () => {
  it("a song with code regions: Cancel writes nothing and shows no save dialog", async () => {
    const d = flow({ ask: vi.fn(async () => "Cancel") });
    await exportWithWarning(d);
    expect(d.ask).toHaveBeenCalledWith(expect.stringContaining("Lead"), expect.anything());
    expect(d.pickPath).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
  });

  it("Continue asks for the file, writes it and says so", async () => {
    const d = flow();
    await exportWithWarning(d);
    expect(d.pickPath).toHaveBeenCalled();
    expect(d.write).toHaveBeenCalledWith("/x/song.mid");
    expect(d.onMessage).toHaveBeenCalledWith("Exported song.mid");
  });

  it("a song without code regions asks nothing", async () => {
    const d = flow({ project: plain });
    await exportWithWarning(d);
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.write).toHaveBeenCalled();
  });

  it("a failed write says why", async () => {
    const d = flow({ project: plain, write: vi.fn(async () => { throw new Error("disk full"); }) });
    await exportWithWarning(d);
    expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/Export failed: .*disk full/), true);
  });
});
