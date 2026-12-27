// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, cleanup, waitFor } from "@testing-library/react";

type Handler = (event: { payload: unknown }) => void;
let handler: Handler = () => {};
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async (cb: Handler) => { handler = cb; return () => {}; } }),
}));


import { useFileDrop, fileDragZone } from "./fileDrop";
import { onLibraryDrag, setDropAim, type LibraryDragEvent } from "./libraryDrag";

const entry = { id: "user:ab", name: "Kick one", file_name: "Kick one.wav", bytes: 1, facts: null };
let lanes: HTMLDivElement;
let got: LibraryDragEvent[];
let off: () => void;

beforeEach(() => {
  lanes = document.createElement("div");
  lanes.setAttribute("data-drop-zone", "tracks");
  document.body.appendChild(lanes);
  document.elementFromPoint = () => lanes;
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  got = [];
  off = onLibraryDrag((e) => got.push(e));
});
afterEach(() => { off(); cleanup(); document.body.innerHTML = ""; });

const fire = (type: string, extra: Record<string, unknown> = {}) => handler({ payload: { type, ...extra } });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("files dragged in from Finder, as Tauri reports them", () => {
  it("over the Tracks lanes: a hint at the pointer, in the points Tauri reports, then cancelled on leave", async () => {
    const importPaths = vi.fn(async () => []);
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    fire("enter", { paths: ["/x/Kick one.wav"], position: { x: 40, y: 60 } });
    expect(fileDragZone()).toBe("tracks");
    expect(got.at(-1)).toMatchObject({ phase: "move", clientX: 40, clientY: 60, item: { kind: "sample", label: "Kick one" } });
    fire("leave");
    expect(fileDragZone()).toBeNull();
    expect(got.at(-1)?.phase).toBe("cancel");
  });

  it("dropped on the Tracks lanes: the hint is cleared, the file is imported and placed where it was released", async () => {
    const importPaths = vi.fn(async () => [entry]);
    const landing = { row: 2, bar: 4, swap: false, trackId: null, fx: false, label: "Kick one" } as const;
    const aim = vi.fn(() => landing);
    setDropAim(aim);
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    fire("enter", { paths: ["/x/Kick one.wav"], position: { x: 40, y: 60 } });
    fire("drop", { paths: ["/x/Kick one.wav"], position: { x: 40, y: 60 } });
    await flush();
    expect(aim).toHaveBeenCalledWith(40, 60, "sample");
    expect(importPaths).toHaveBeenCalledWith(["/x/Kick one.wav"]);
    const drop = got.find((e) => e.phase === "drop");
    expect(drop).toMatchObject({ landing, item: { kind: "sample", name: "user:ab", label: "Kick one", fileName: "Kick one.wav" } });
    expect(got.at(-2)?.phase).toBe("cancel");
    setDropAim(null);
  });

  it("dropped on the Library: imported, the Tracks lanes get no drop", async () => {
    const library = document.createElement("aside");
    library.setAttribute("data-drop-zone", "library");
    const inside = document.createElement("div");
    library.appendChild(inside);
    document.body.appendChild(library);
    document.elementFromPoint = () => inside;
    const importPaths = vi.fn(async () => [entry]);
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    fire("drop", { paths: ["/x/Kick one.wav"], position: { x: 40, y: 60 } });
    await flush();
    expect(importPaths).toHaveBeenCalledWith(["/x/Kick one.wav"]);
    expect(got.some((e) => e.phase === "drop")).toBe(false);
  });
});

describe("the line at the pointer while a file is in the air or importing", () => {
  it("outside both zones it says where to drop; on the Library it says it will import", async () => {
    const { useFileNote } = await import("./fileDrop");
    const library = document.createElement("aside");
    library.setAttribute("data-drop-zone", "library");
    document.body.appendChild(library);
    const { result } = renderHook(() => ({ note: useFileNote() }));
    renderHook(() => useFileDrop({ importPaths: vi.fn(async () => []), message: vi.fn(), songNow: () => 1 }));
    await flush();
    document.elementFromPoint = () => document.body;
    fire("over", { position: { x: 40, y: 60 } });
    await waitFor(() => expect(result.current.note?.text).toBe("Drop on the Library or the Tracks"));
    document.elementFromPoint = () => library;
    fire("over", { position: { x: 40, y: 60 } });
    await waitFor(() => expect(result.current.note?.text).toBe("Release to import into My samples"));
  });

  it("while a dropped file imports, it says so; after the import the line is gone", async () => {
    const { useFileNote } = await import("./fileDrop");
    let finish!: (v: unknown[]) => void;
    const importPaths = vi.fn(() => new Promise<never[]>((r) => { finish = r as never; }));
    const { result } = renderHook(() => ({ note: useFileNote() }));
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    fire("drop", { paths: ["/x/Mono tone.wav"], position: { x: 40, y: 60 } });
    await waitFor(() => expect(result.current.note?.text).toBe("Importing Mono tone.wav…"));
    finish([]);
    await waitFor(() => expect(result.current.note).toBeNull());
  });

  it("two files dropped in a row: the first finishing does not clear the second's line; the line goes when the last one is done", async () => {
    const { useFileNote } = await import("./fileDrop");
    const finishers: Array<(v: unknown[]) => void> = [];
    const importPaths = vi.fn(() => new Promise<never[]>((r) => { finishers.push(r as never); }));
    const { result } = renderHook(() => ({ note: useFileNote() }));
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    fire("drop", { paths: ["/x/First.wav"], position: { x: 40, y: 60 } });
    await waitFor(() => expect(importPaths).toHaveBeenCalledTimes(1));
    fire("drop", { paths: ["/x/Second.wav"], position: { x: 40, y: 60 } });
    await waitFor(() => expect(importPaths).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.note?.text).toBe("Importing Second.wav…"));
    finishers[0]([]);
    await new Promise((r) => setTimeout(r, 30));
    expect(result.current.note?.text).toBe("Importing Second.wav…");
    finishers[1]([]);
    await waitFor(() => expect(result.current.note).toBeNull());
  });

  it("a file dropped on no zone: no Importing line; the message says where to drop", async () => {
    const { useFileNote } = await import("./fileDrop");
    const message = vi.fn();
    const importPaths = vi.fn(async () => []);
    const { result } = renderHook(() => ({ note: useFileNote() }));
    renderHook(() => useFileDrop({ importPaths, message, songNow: () => 1 }));
    await flush();
    document.elementFromPoint = () => document.body;
    fire("drop", { paths: ["/x/a.wav"], position: { x: 40, y: 60 } });
    await flush();
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.note).toBeNull();
    expect(importPaths).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledWith(expect.stringMatching(/Drop audio files/), true);
  });

  it("a drag that leaves the window while a file is importing keeps the Importing line", async () => {
    const { useFileNote } = await import("./fileDrop");
    let finish!: (v: unknown[]) => void;
    const importPaths = vi.fn(() => new Promise<never[]>((r) => { finish = r as never; }));
    const { result } = renderHook(() => ({ note: useFileNote() }));
    renderHook(() => useFileDrop({ importPaths, message: vi.fn(), songNow: () => 1 }));
    await flush();
    const tracks = document.createElement("section");
    tracks.setAttribute("data-drop-zone", "tracks");
    document.body.appendChild(tracks);
    document.elementFromPoint = () => tracks;
    fire("drop", { paths: ["/x/Mono tone.wav"], position: { x: 40, y: 60 } });
    await waitFor(() => expect(result.current.note?.text).toBe("Importing Mono tone.wav…"));
    fire("leave", {});
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.note?.text).toBe("Importing Mono tone.wav…");
    finish([]);
    await waitFor(() => expect(result.current.note).toBeNull());
    tracks.remove();
  });
});
