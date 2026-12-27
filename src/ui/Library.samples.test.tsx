// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Library } from "./Library";
import { tauri } from "../test/tauri";
import { onLibraryDrag, type LibraryDragEvent } from "./libraryDrag";
import { setFileDragZone } from "./fileDrop";

vi.mock("../engine/preview", () => ({
  previewLibrarySample: vi.fn(),
  previewLibrarySynth: vi.fn(),
  stopLibraryPreview: vi.fn(),
}));

const KICK = { id: "user:" + "aa".repeat(32), name: "Kick one", file_name: "Kick one.wav", bytes: 10, facts: null };
const PAD = { id: "user:" + "bb".repeat(32), name: "Pad", file_name: "Pad.wav", bytes: 20, facts: null };

function setup() {
  const props = { width: 240, onRename: vi.fn(), onDelete: vi.fn(), onMessage: vi.fn() };
  render(<Library {...props} />);
  return props;
}

beforeEach(() => {
  tauri.handlers.sample_list = () => [KICK, PAD];
});
afterEach(() => { cleanup(); tauri.reset(); });

describe("the My samples section of the Library", () => {
  it("lists the imported samples with their count, above the bundled ones", async () => {
    setup();
    expect(await screen.findByText("My samples · 2")).toBeTruthy();
    expect(screen.getByText("Kick one")).toBeTruthy();
    expect(screen.getByText("Pad")).toBeTruthy();
    const section = screen.getByText("My samples · 2");
    const synths = screen.getByText(/^Synths · /);
    expect(section.compareDocumentPosition(synths) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("double-click renames inline: Enter commits the new name, Escape leaves it alone", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Kick one"));
    const box = screen.getByLabelText("Rename Kick one") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Kick two" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(props.onRename).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByText("Kick one"));
    const again = screen.getByLabelText("Rename Kick one") as HTMLInputElement;
    fireEvent.change(again, { target: { value: "Kick two" } });
    fireEvent.keyDown(again, { key: "Enter" });
    expect(props.onRename).toHaveBeenCalledWith(KICK.id, "Kick two");
  });

  it("clicking away from the rename box saves the new name", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Pad"));
    const box = screen.getByLabelText("Rename Pad") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Pad two" } });
    fireEvent.blur(box);
    expect(props.onRename).toHaveBeenCalledTimes(1);
    expect(props.onRename).toHaveBeenCalledWith(PAD.id, "Pad two");
  });

  it("Escape cancels: the blur that follows does not save", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Pad"));
    const box = screen.getByLabelText("Rename Pad") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Nope" } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.blur(box);
    expect(props.onRename).not.toHaveBeenCalled();
  });

  it("Enter saves once; the blur after it does not save again", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Pad"));
    const box = screen.getByLabelText("Rename Pad") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Pad two" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.blur(box);
    expect(props.onRename).toHaveBeenCalledTimes(1);
  });

  it("a rename that follows an Enter rename is still saved by clicking away", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Kick one"));
    const first = screen.getByLabelText("Rename Kick one") as HTMLInputElement;
    fireEvent.change(first, { target: { value: "Kick two" } });
    fireEvent.keyDown(first, { key: "Enter" });
    fireEvent.doubleClick(screen.getByText("Pad"));
    const second = screen.getByLabelText("Rename Pad") as HTMLInputElement;
    fireEvent.change(second, { target: { value: "Pad two" } });
    fireEvent.blur(second);
    expect(props.onRename).toHaveBeenLastCalledWith(PAD.id, "Pad two");
  });

  it("an empty name keeps the old one", async () => {
    const props = setup();
    fireEvent.doubleClick(await screen.findByText("Pad"));
    const box = screen.getByLabelText("Rename Pad") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.blur(box);
    expect(props.onRename).not.toHaveBeenCalled();
  });

  it("the right-click menu deletes through the app's warning", async () => {
    const props = setup();
    fireEvent.contextMenu(await screen.findByText("Pad"));
    fireEvent.click(screen.getByText("Delete…"));
    expect(props.onDelete).toHaveBeenCalledWith(PAD.id, "Pad");
  });

  it("dragging an imported sample to Tracks carries its name and file name", async () => {
    setup();
    const got: LibraryDragEvent[] = [];
    const off = onLibraryDrag((e) => got.push(e));
    fireEvent.pointerDown(await screen.findByText("Kick one"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
    fireEvent.pointerUp(window, { clientX: 40, clientY: 40 });
    off();
    const drop = got.find((e) => e.phase === "drop");
    expect(drop?.item).toEqual({ kind: "sample", name: KICK.id, label: "Kick one", fileName: "Kick one.wav" });
  });

  it("while a file is over the Library, it shows that the file will be imported", async () => {
    setup();
    setFileDragZone("library");
    expect(await screen.findByText("Release to import")).toBeTruthy();
    setFileDragZone(null);
    await waitFor(() => expect(screen.queryByText("Release to import")).toBeNull());
  });

  it("a failed read of the library says why", async () => {
    tauri.handlers.sample_list = () => { throw new Error("index.json is from a newer build"); };
    const props = setup();
    await waitFor(() => expect(props.onMessage).toHaveBeenCalledWith(expect.stringMatching(/newer build/), true));
  });
});
