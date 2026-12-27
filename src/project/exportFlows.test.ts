import { describe, expect, it, vi } from "vitest";
import { exportRbFlow, exportWithWarning } from "./exportFlows";
import { STREAM_LENGTH } from "../code/random";
import { notePattern, project, region, synthTrack } from "../test/builders";
import type { TableState } from "../code/randomTable";
import type { Project } from "./types";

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

describe("exportRbFlow: Sonic Pi code", () => {
  const TABLE = new Float64Array(STREAM_LENGTH).map((_, i) => ((i * 2654435761) % 1000003) / 1000003);
  const codeProject = (source: string) => project([synthTrack("t1", { synth: "prophet" })],
    [region("c", "t1", 0, 1, notePattern(1, []), { name: "Lead", code: { source, valid: source, seed: 7 } })]);
  const deps = (p: Project, table: TableState, ask: ReturnType<typeof vi.fn>) => ({
    project: p, table, ask, pickPath: vi.fn(async () => "/x/song.rb"), write: vi.fn(async () => {}), onMessage: vi.fn(),
    samplePaths: vi.fn(async () => new Map<string, string | null>()),
  });

  it("a refusal says why, and nothing is saved: no save dialog, no file", async () => {
    const ask = vi.fn(async () => "OK");
    const d = deps(codeProject("play rrand_i(60, 72)"), { status: "idle" }, ask);
    await exportRbFlow(d);
    expect(ask).toHaveBeenCalledWith(expect.stringMatching(/Lead \(bar 1\): the random table is not loaded yet/), expect.anything());
    expect(d.pickPath).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
  });

  it("a warning asks Continue or Cancel; Cancel saves nothing", async () => {
    const ask = vi.fn(async () => "Cancel");
    const d = deps(codeProject("sleep 2\nplay 60, sustain: 3\nsleep 2"), { status: "ready", table: TABLE }, ask);
    await exportRbFlow(d);
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("holds past the region end"), expect.anything());
    expect(d.pickPath).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
  });

  it("a warning continued by the user writes the file with the code in it", async () => {
    const ask = vi.fn(async () => "Continue");
    const d = deps(codeProject("sleep 2\nplay 60, sustain: 3\nsleep 2"), { status: "ready", table: TABLE }, ask);
    await exportRbFlow(d);
    expect(d.write).toHaveBeenCalledWith("/x/song.rb", expect.stringContaining("play 60, sustain: 3"));
  });

  it("a clean song asks nothing and writes the file", async () => {
    const ask = vi.fn(async () => "Continue");
    const d = deps(codeProject("play 60\nsleep 1"), { status: "idle" }, ask);
    await exportRbFlow(d);
    expect(ask).not.toHaveBeenCalled();
    expect(d.write).toHaveBeenCalledWith("/x/song.rb", expect.stringContaining("use_random_seed 7"));
  });

  it("a failed write is reported", async () => {
    const d = { ...deps(codeProject("play 60\nsleep 1"), { status: "idle" }, vi.fn()), write: vi.fn(async () => { throw new Error("disk full"); }) };
    await exportRbFlow(d);
    expect(d.onMessage).toHaveBeenCalledWith(expect.stringMatching(/Export failed: .*disk full/), true);
  });
});

describe("the Sonic Pi export dialogs list at most 8 lines", () => {
  it("ten refused regions: seven named, then 'and 3 more'", async () => {
    const regions = Array.from({ length: 10 }, (_, i) => region(`c${i}`, "t1", i, 1, notePattern(1, []), { name: `R${i}`, code: { source: "play rrand_i(60, 72)", valid: "play rrand_i(60, 72)", seed: i } }));
    const many = project([synthTrack("t1", { synth: "prophet" })], regions);
    const ask = vi.fn(async (_text: string, _opts: unknown) => "OK");
    await exportRbFlow({ project: many, table: { status: "idle" }, ask, pickPath: vi.fn(async () => "/x/a.rb"), write: vi.fn(async () => {}), onMessage: vi.fn(), samplePaths: vi.fn(async () => new Map<string, string | null>()) });
    const text = ask.mock.calls[0][0];
    expect(text).toMatch(/and 3 more/);
    expect(text).not.toMatch(/R9 \(/);
    expect(text.split("\n").filter((l) => l.startsWith("R")).length).toBe(7);
  });
});
