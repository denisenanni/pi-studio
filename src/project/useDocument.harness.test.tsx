// @vitest-environment jsdom
// Harness for the document and playback hooks: each action that reads the project (save, both exports,
// bounce, Quit, Open, New, play) must see the text typed less than 300 ms before it. Each test fails if the
// flush call of its route is removed.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { message, open, save } from "@tauri-apps/plugin-dialog";
import { tauri } from "../test/tauri";
import { useDocument } from "./useDocument";
import { usePlayback } from "./usePlayback";
import { reducer, type StoreState } from "./store";
import { notePattern, project, region, synthTrack } from "../test/builders";
import { CodeEditor } from "../ui/CodeEditor";
import { DialogHost } from "../ui/dialogs";
import { bounceStart, bounceNotices, transportPlay, transportStop } from "../engine/transport";
import { exportRb } from "./exportRb";
import { exportMidi } from "./midiFile";
import type { Project } from "./types";
import { makeEmptyProject, serializeProject } from "./projectFile";
import { hasUserSamples, loadUserSample } from "../engine/userSamples";

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn(), save: vi.fn(), open: vi.fn() }));
vi.mock("../engine/client", () => ({
  initEngine: vi.fn(async () => {}),
  getEngine: () => null,
  getEngineError: () => null,
  getSample: () => undefined,
  restartEngine: vi.fn(async () => ({ kind: "ready" })),
  onEngineState: () => () => {},
  onEngineReplaced: () => () => {},
  registerSample: () => {},
  unregisterSample: () => {},
}));
vi.mock("../engine/transport", () => ({
  bounceBusy: vi.fn(async () => null),
  bounceNotices: vi.fn(async () => []),
  bounceStart: vi.fn(async () => true),
  transportPlay: vi.fn(),
  transportStop: vi.fn(),
  transportUpdate: vi.fn(),
  onTransport: vi.fn(() => () => {}),
}));
vi.mock("./exportRb", async (orig) => {
  const m = await orig<typeof import("./exportRb")>();
  return { ...m, exportRb: vi.fn(m.exportRb) };
});
vi.mock("./midiFile", async (orig) => {
  const m = await orig<typeof import("./midiFile")>();
  return { ...m, exportMidi: vi.fn(m.exportMidi) };
});

const TYPED = "play 69";

function start(): StoreState {
  const code = { source: "play 60", valid: "play 60", seed: 5 };
  const p: Project = project([synthTrack("lead")], [region("c", "lead", 0, 4, notePattern(1, []), { code })]);
  return { project: p, selection: { trackId: "lead", regionIds: [] }, undo: [], redo: [] };
}

type Api = { current: { doc: ReturnType<typeof useDocument>; pb: ReturnType<typeof usePlayback> } | null };

/** The real reducer, the real document and playback hooks, and the code editor of region "c". */
function Harness({ api }: { api: Api }) {
  const [state, dispatch] = useReducer(reducer, undefined, start);
  const doc = useDocument({ project: state.project, dispatch, onMessage: () => {}, onEditCommand: () => {} });
  const pb = usePlayback(state.project, true, false);
  api.current = { doc, pb };
  const r = state.project.regions.find((x) => x.id === "c");   // gone after New: the editor goes with it
  return <>
    {r && <CodeEditor key={r.id} project={state.project} region={r} track={state.project.tracks[0]} dispatch={dispatch} />}
    <DialogHost />
  </>;
}

/** Mount, then type the text: it is pending (the 300 ms timer has not run). */
async function typeNow(text = TYPED): Promise<Api> {
  const api: Api = { current: null };
  render(<Harness api={api} />);
  fireEvent.change(screen.getByLabelText("Code"), { target: { value: text } });
  await act(async () => {});
  return api;
}

/** Click a button of the open in-app dialog; the flow that asked runs on to the end. */
async function answerDialog(label: string) {
  const dialog = screen.getByRole("dialog");
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: label })); });
  for (let i = 0; i < 5; i++) await act(async () => {});
}

/** A menu command, as the native menu sends it; the async steps after it run to the end. */
async function menu(id: string) {
  await act(async () => { tauri.emit("menu", id); });
  for (let i = 0; i < 5; i++) await act(async () => {});
}
const sentCode = (text: string) => text.includes(TYPED);

beforeEach(() => {
  vi.useFakeTimers();
  tauri.reset();
  tauri.listeners = {};
  tauri.handlers.take_pending_opens = () => [];   // the app's startup answers (as in AppShell.test)
  tauri.handlers.midi_devices = () => [];
  vi.mocked(message).mockReset().mockResolvedValue("Cancel");
  vi.mocked(save).mockReset().mockResolvedValue("/work/song.pistudio");
  vi.mocked(open).mockReset().mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("hooks send the text typed less than 300 ms before", () => {
  it("save (writes the song with the typed code)", async () => {
    await typeNow();
    await menu("save");
    const saved = tauri.callsTo("save_text_file");
    expect(saved).toHaveLength(1);
    expect(sentCode(String(saved[0].contents))).toBe(true);
  });

  it("export as Sonic Pi code (.rb) sees the typed code", async () => {
    await typeNow();
    vi.mocked(save).mockResolvedValue("/work/song.rb");
    await menu("export-rb");
    const seen = vi.mocked(exportRb).mock.calls.at(-1)![0] as Project;
    expect(seen.regions[0].code!.source).toBe(TYPED);
  });

  it("export as Sonic Pi code: a warning that Cancel stops writes nothing", async () => {
    await typeNow("sleep 2\nplay 60, sustain: 3\nsleep 2");   // a note held past the region end
    await menu("export-rb");
    expect(screen.getByRole("dialog", { name: "Export as Sonic Pi Code" })).toBeTruthy();
    await answerDialog("Cancel");
    expect(vi.mocked(save)).not.toHaveBeenCalled();
    expect(tauri.callsTo("save_text_file")).toHaveLength(0);
  });

  it("export as Sonic Pi code: a refusal (the random table is not loaded) writes nothing", async () => {
    await typeNow("play rrand_i(60, 72)");
    await menu("export-rb");
    expect(screen.getByRole("dialog", { name: "Export as Sonic Pi Code" }).textContent).toMatch(/cannot be exported yet/);
    await answerDialog("OK");
    expect(vi.mocked(save)).not.toHaveBeenCalled();
  });

  it("export as MIDI sees the typed code", async () => {
    await typeNow();
    vi.mocked(save).mockResolvedValue("/work/song.mid");
    await menu("export-mid");
    await answerDialog("Continue");   // the MIDI warning: code regions are left out
    const seen = vi.mocked(exportMidi).mock.calls.at(-1)![0] as Project;
    expect(seen.regions[0].code!.source).toBe(TYPED);
  });

  it("bounce (Export as audio) sees the typed code, in its notices and in the bounce", async () => {
    await typeNow();
    vi.mocked(save).mockResolvedValue("/work/song.wav");
    await menu("export-wav");
    const notices = vi.mocked(bounceNotices).mock.calls.at(-1)![0] as Project;
    expect(notices.regions[0].code!.source).toBe(TYPED);
    const started = vi.mocked(bounceStart).mock.calls.at(-1)!;
    expect((started[3] as () => Project)().regions[0].code!.source).toBe(TYPED);
  });

  it("Quit asks to save: the typed text makes the song changed, so the prompt appears and Cancel keeps it open", async () => {
    await typeNow();
    await menu("quit");
    expect(vi.mocked(message)).toHaveBeenCalledTimes(1);
    expect(tauri.callsTo("app_exit")).toHaveLength(0);
  });

  it("Open asks to save first when the typed text is unsaved", async () => {
    await typeNow();
    await menu("open");
    expect(vi.mocked(message)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(open)).not.toHaveBeenCalled();
  });

  it("New asks to save first when the typed text is unsaved", async () => {
    await typeNow();
    await menu("new");
    expect(vi.mocked(message)).toHaveBeenCalledTimes(1);
  });

  it("autosave (every 30 s) writes the typed code too", async () => {
    // Type 200 ms before the 30 s autosave: the editor's 300 ms apply has not run yet, so only the flush can get it in.
    const api: Api = { current: null };
    render(<Harness api={api} />);
    await act(async () => { vi.advanceTimersByTime(29_800); });
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: TYPED } });
    await act(async () => { vi.advanceTimersByTime(200); });
    const written = tauri.callsTo("autosave_write");
    expect(written.length).toBeGreaterThan(0);
    expect(sentCode(String(written.at(-1)!.contents))).toBe(true);
  });

  it("play starts the transport with the typed code", async () => {
    const api = await typeNow();
    await act(async () => { await api.current!.pb.play(); });
    const call = vi.mocked(transportPlay).mock.calls.at(-1)!;
    expect((call[1] as Project).regions[0].code!.source).toBe(TYPED);
  });
});

describe("closing a song frees its user samples", () => {
  it("New stops playback and frees the samples the song had loaded", async () => {
    const id = "user:" + "ab".repeat(32);
    tauri.handlers.sample_load = () => ({ bufnum: 1000, frames: 4410, channels: 1, sample_rate: 44100 });
    // Only the document hook: after New the harness's editor (region "c") is gone, so it cannot render.
    const api: { current: ReturnType<typeof useDocument> | null } = { current: null };
    function Bare() {
      const [state, dispatch] = useReducer(reducer, undefined, start);
      api.current = useDocument({ project: state.project, dispatch, onMessage: () => {}, onEditCommand: () => {} });
      return null;
    }
    render(<Bare />);
    await act(async () => { await loadUserSample(id); });
    expect(hasUserSamples()).toBe(true);
    await act(async () => { await api.current!.newSong(); });
    expect(vi.mocked(transportStop)).toHaveBeenCalled();
    expect(tauri.callsTo("sample_free_all")).toHaveLength(1);
    expect(hasUserSamples()).toBe(false);
  });
});

describe("New and quit: an old song never comes back at the next start", () => {
  // The autosave file as the Rust side keeps it: a write takes a moment to land.
  let file: string | null;
  beforeEach(() => {
    file = null;
    localStorage.removeItem("sx-last-file");
    tauri.handlers.autosave_write = async (a) => {
      await new Promise((r) => setTimeout(r, 1000));
      file = String(a.contents);
    };
    tauri.handlers.autosave_clear = () => { file = null; };
    tauri.handlers.autosave_read = () => file;
  });

  it("New while an autosave write is still running leaves no autosave behind", async () => {
    await typeNow();
    // The 30 s autosave starts writing the song; the write has not landed yet when New is chosen.
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.mocked(message).mockResolvedValue("Don't Save");
    await menu("new");
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(file).toBeNull();
  });

  it("New, then quit: the next start finds no autosave and no last song", async () => {
    localStorage.setItem("sx-last-file", "/work/old.pistudio");
    await typeNow();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(file).not.toBeNull();   // the song was autosaved
    vi.mocked(message).mockResolvedValue("Don't Save");
    await menu("new");
    await menu("quit");
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(file).toBeNull();
    expect(localStorage.getItem("sx-last-file")).toBeNull();
    expect(tauri.callsTo("app_exit")).toHaveLength(1);
  });

  it("Open with Don't Save: the song that was replaced leaves no autosave behind", async () => {
    await typeNow();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(file).not.toBeNull();   // song A is autosaved
    tauri.handlers.read_text_file = () => serializeProject(makeEmptyProject());
    vi.mocked(message).mockResolvedValue("Don't Save");
    vi.mocked(open).mockResolvedValue("/work/b.pistudio");
    await menu("open");
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(file).toBeNull();   // a crash now must not offer to restore song A
  });

  it("a write that never answers does not hold back the next clear", async () => {
    tauri.handlers.autosave_write = () => new Promise(() => {});
    await typeNow();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.mocked(message).mockResolvedValue("Don't Save");
    await menu("new");
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(tauri.callsTo("autosave_clear").length).toBeGreaterThan(0);
  });

  it("a write that lands after the clear is cleared again: the old song does not come back", async () => {
    // The write is slower than the 5 s wait, so the clear runs first; the write then lands and must be cleared again.
    tauri.handlers.autosave_write = async (a) => {
      await new Promise((r) => setTimeout(r, 6000));
      file = String(a.contents);
    };
    await typeNow();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.mocked(message).mockResolvedValue("Don't Save");
    await menu("new");
    // 35 s: the 5 s wait gives up and the clear goes out; 36 s: the write lands after it.
    await act(async () => { vi.advanceTimersByTime(5_000); });
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(file).toBeNull();
  });

  it("a write that fails does not stop the clear after it", async () => {
    tauri.handlers.autosave_write = async () => { throw new Error("disk full"); };
    await typeNow();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.mocked(message).mockResolvedValue("Don't Save");
    await menu("new");
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(tauri.callsTo("autosave_clear").length).toBeGreaterThan(0);
  });
});
