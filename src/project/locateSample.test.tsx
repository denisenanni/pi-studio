// @vitest-environment jsdom
// "Locate file…" for a missing sample, through the real document hook and reducer: the picked file is imported, every
// track that played the missing sample plays the picked one, and one undo puts them back.
import { act, cleanup, render } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { tauri } from "../test/tauri";
import { useDocument } from "./useDocument";
import { reducer, type Action, type StoreState } from "./store";
import { project, sampleTrack } from "../test/builders";

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: vi.fn(), save: vi.fn(), open: vi.fn() }));
vi.mock("../engine/client", () => ({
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
  bounceBusy: vi.fn(async () => null), bounceNotices: vi.fn(async () => []), bounceStart: vi.fn(async () => true),
  transportPlay: vi.fn(), transportStop: vi.fn(), transportUpdate: vi.fn(), onTransport: vi.fn(() => () => {}),
}));

const OLD = "user:old";
const NEW_FILE = { id: "user:new", name: "Kick two", file_name: "Kick two.wav", bytes: 10, facts: null };

type Api = { current: { doc: ReturnType<typeof useDocument>; state: StoreState; messages: string[]; dispatch: (a: Action) => void } | null };

function song(): StoreState {
  const p = {
    ...project([sampleTrack("a", OLD), sampleTrack("b", OLD), sampleTrack("c", "bd_haus")], []),
    sampleMeta: { [OLD]: { name: "Kick one", fileName: "Kick one.wav" } },
  };
  return { project: p, selection: { trackId: null, regionIds: [] }, undo: [], redo: [] };
}

function Harness({ api }: { api: Api }) {
  const [state, dispatch] = useReducer(reducer, undefined, song);
  const messages: string[] = [];
  const doc = useDocument({ project: state.project, dispatch, onMessage: (t) => messages.push(t), onEditCommand: () => {} });
  api.current = { doc, state, messages, dispatch };
  return null;
}

async function mount(): Promise<Api> {
  const api: Api = { current: null };
  render(<Harness api={api} />);
  await act(async () => {});
  return api;
}

beforeEach(() => {
  localStorage.clear();   // a launch reads the last song and whether it is the first one: each test starts as a first launch
  tauri.reset();
  tauri.listeners = {};
  tauri.handlers.take_pending_opens = () => [];
  tauri.handlers.midi_devices = () => [];
  tauri.handlers.sample_list = () => [];
  tauri.handlers.sample_import = () => ({ entry: NEW_FILE, existing: false, warnings: [] });
  vi.mocked(open).mockReset().mockResolvedValue(null);
});
afterEach(() => cleanup());

describe("Locate file… on a missing sample", () => {
  it("imports the picked file, and every track that played the missing sample plays it; the other track is untouched", async () => {
    vi.mocked(open).mockResolvedValue("/work/Kick two.wav");
    const api = await mount();
    await act(async () => { await api.current!.doc.locateSample(OLD); });
    expect(api.current!.state.project.tracks.map((t) => t.sample)).toEqual(["user:new", "user:new", "bd_haus"]);
    expect(api.current!.state.project.sampleMeta?.["user:new"]).toEqual({ name: "Kick two", fileName: "Kick two.wav" });
  });

  it("is one undo step", async () => {
    vi.mocked(open).mockResolvedValue("/work/Kick two.wav");
    const api = await mount();
    await act(async () => { await api.current!.doc.locateSample(OLD); });
    expect(api.current!.state.undo).toHaveLength(1);
    act(() => { api.current!.dispatch({ type: "undo" }); });
    expect(api.current!.state.project.tracks.map((t) => t.sample)).toEqual([OLD, OLD, "bd_haus"]);
  });

  it("cancelling the picker changes nothing", async () => {
    const api = await mount();
    await act(async () => { await api.current!.doc.locateSample(OLD); });
    expect(api.current!.state.project.tracks.map((t) => t.sample)).toEqual([OLD, OLD, "bd_haus"]);
  });

  it("a song opened while the import runs: the sample is imported, no track of the new song changes, and the user is told", async () => {
    vi.mocked(open).mockResolvedValue("/work/Kick two.wav");
    let finish!: () => void;
    tauri.handlers.sample_import = () => new Promise((resolve) => { finish = () => resolve({ entry: NEW_FILE, existing: false, warnings: [] }); });
    const api = await mount();
    let located!: Promise<void>;
    await act(async () => { located = api.current!.doc.locateSample(OLD); });
    await act(async () => {});
    // Another song (it also plays the missing sample) is opened while the import is still running.
    await act(async () => { await api.current!.doc.newSong(); });
    await act(async () => { api.current!.dispatch({ type: "load", project: project([sampleTrack("z", OLD)], []) }); });
    await act(async () => { finish(); await located; });
    expect(tauri.calls.some((c) => c.cmd === "sample_import")).toBe(true);
    expect(api.current!.state.project.tracks.map((t) => t.sample)).toEqual([OLD]);
    expect(api.current!.messages.at(-1)).toMatch(/another song is open/);
  });

  it("picking the same content says so and changes nothing", async () => {
    vi.mocked(open).mockResolvedValue("/work/Kick one.wav");
    tauri.handlers.sample_import = () => ({ entry: { ...NEW_FILE, id: OLD }, existing: true, warnings: [] });
    const api = await mount();
    await act(async () => { await api.current!.doc.locateSample(OLD); });
    expect(api.current!.state.project.tracks.map((t) => t.sample)).toEqual([OLD, OLD, "bd_haus"]);
    expect(api.current!.messages).toContain("That file is already the sample this song uses.");
  });
});
