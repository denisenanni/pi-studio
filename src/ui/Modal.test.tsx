// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Modal, type ModalButton } from "./Modal";
import { DialogHost, appAsk, askDialog } from "./dialogs";

afterEach(cleanup);

const two: ModalButton[] = [{ label: "Cancel", value: "cancel", cancel: true }, { label: "Convert", value: "convert", primary: true }];

describe("Modal", () => {
  it("shows the title, the body, the list, and the buttons in order, the primary one highlighted", () => {
    render(<Modal title="Convert to notes?" body="Lead becomes 2 notes." list={["Stored release (0.2) no longer changes these notes."]} buttons={two} onChoose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Convert to notes?" });
    expect(dialog.textContent).toContain("Lead becomes 2 notes.");
    expect(dialog.querySelectorAll("li")).toHaveLength(1);
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Cancel", "Convert"]);
    expect(buttons[1].classList.contains("primary")).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);   // the primary button has focus
  });

  it("Enter takes the primary button and Esc the cancel button, even with the Cancel button focused", () => {
    const onChoose = vi.fn();
    render(<Modal title="t" body="b" buttons={two} onChoose={onChoose} />);
    screen.getByRole("button", { name: "Cancel" }).focus();
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onChoose.mock.calls.map(([v]) => v)).toEqual(["convert", "cancel"]);
  });

  it("a single OK button answers both Enter and Esc with its value", () => {
    const onChoose = vi.fn();
    render(<Modal title="t" body="b" buttons={[{ label: "OK", value: "ok", primary: true }]} onChoose={onChoose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onChoose).toHaveBeenLastCalledWith("ok");
  });

  it("Tab stays inside the dialog: it wraps from the last button to the first, and back", () => {
    render(<Modal title="t" body="b" buttons={two} onChoose={() => {}} />);
    const [cancel, convert] = screen.getAllByRole("button");
    convert.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(convert);
  });

  it("the app's keys do not reach the app while the dialog is open", () => {
    const appKey = vi.fn();
    window.addEventListener("keydown", appKey);
    render(<Modal title="t" body="b" buttons={two} onChoose={() => {}} />);
    fireEvent.keyDown(window, { key: " " });
    fireEvent.keyDown(window, { key: "Enter" });
    window.removeEventListener("keydown", appKey);
    expect(appKey).not.toHaveBeenCalled();
  });

  it("focus goes back to what had it when the dialog closes", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (<>
        <button onClick={() => setOpen(true)}>Open</button>
        {open && <Modal title="t" body="b" buttons={[{ label: "OK", value: "ok", primary: true }]} onChoose={() => setOpen(false)} />}
      </>);
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("askDialog and the host", () => {
  it("the host shows requests one after another, and each answer goes to its own asker", async () => {
    render(<DialogHost />);
    let first!: Promise<string>, second!: Promise<string>;
    act(() => {
      first = askDialog({ title: "First", body: "a", buttons: [{ label: "OK", value: "one", primary: true }] });
      second = askDialog({ title: "Second", body: "b", buttons: [{ label: "OK", value: "two", primary: true }] });
    });
    expect(screen.getByRole("dialog", { name: "First" })).toBeTruthy();
    await act(async () => { fireEvent.keyDown(window, { key: "Enter" }); });
    expect(await first).toBe("one");
    expect(screen.getByRole("dialog", { name: "Second" })).toBeTruthy();
    // The new dialog takes focus on its own primary button, not the one that was removed.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "OK" }));
    await act(async () => { fireEvent.keyDown(window, { key: "Enter" }); });
    expect(await second).toBe("two");
  });

  it("appAsk answers with the labels the system dialog used: Continue or Cancel", async () => {
    render(<DialogHost />);
    let answer!: Promise<string>;
    act(() => { answer = appAsk("Bounce anyway?", { title: "Bounce Song", kind: "warning", buttons: { ok: "Continue", cancel: "Cancel" } }); });
    expect(screen.getByRole("dialog", { name: "Bounce Song" }).textContent).toContain("Bounce anyway?");
    await act(async () => { fireEvent.keyDown(window, { key: "Enter" }); });
    expect(await answer).toBe("Continue");
  });
});
