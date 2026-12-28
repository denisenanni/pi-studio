// @vitest-environment jsdom
// Component tests: the whole app renders with Tauri mocked. A failed engine start is retried
// five times, 1.5 s apart, before the status turns to error, so these tests wait for that.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tauri } from "../test/tauri";
import { fakeEngineBackend } from "../test/engine";
import { AppShell } from "./AppShell";

// The window title is the only window call; jsdom has no Tauri window.
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));

const ENGINE_FAILS = { timeout: 15000 };

afterEach(() => { cleanup(); tauri.handlers = {}; tauri.calls.length = 0; tauri.listeners = {}; });
// A launch reads the last song and whether it is the first one: each test starts as a first launch (the demo).
beforeEach(() => localStorage.clear());

function answerStartup() {
  tauri.handlers.take_pending_opens = () => [];
  tauri.handlers.midi_devices = () => [];
  tauri.handlers.sample_list = () => [];
}

function failingEngine() {
  answerStartup();
  tauri.handlers.engine_boot = () => { throw "no scsynth"; };
  tauri.handlers.engine_restart = () => { throw "no scsynth"; };
}

describe("AppShell", () => {
  it("space typed in a text field is text: it does not start playback, but on the page it does", async () => {
    answerStartup();
    render(<AppShell />);
    const field = document.createElement("textarea");
    document.body.appendChild(field);
    fireEvent.keyDown(field, { key: " " });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(tauri.callsTo("transport_play")).toHaveLength(0);
    field.remove();
    fireEvent.keyDown(document.body, { key: " " });   // the control: the same key on the page plays
    await waitFor(() => expect(tauri.callsTo("transport_play").length).toBeGreaterThan(0));
  });

  it("space from a focused window handle still plays: the handle takes its own keys, not the transport's", async () => {
    answerStartup();
    render(<AppShell />);
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-start";
    document.body.appendChild(grip);
    fireEvent.keyDown(grip, { key: " " });
    grip.remove();
    await waitFor(() => expect(tauri.callsTo("transport_play").length).toBeGreaterThan(0));
  });

  it("a letter shortcut from a focused window handle does nothing; on the page it works", async () => {
    answerStartup();
    render(<AppShell />);
    const cycle = () => document.querySelector("button[title='Cycle (C)']") as HTMLElement;
    const before = cycle().classList.contains("on");
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-start";
    document.body.appendChild(grip);
    fireEvent.keyDown(grip, { key: "c" });
    grip.remove();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(cycle().classList.contains("on")).toBe(before);
    fireEvent.keyDown(document.body, { key: "c" });   // the control: the same key on the page flips cycle
    await waitFor(() => expect(cycle().classList.contains("on")).toBe(!before));
  });

  it("Cmd+K from a focused window handle still opens the keyboard panel (only the plain keys are the handle's)", async () => {
    answerStartup();
    render(<AppShell />);
    const shown = () => document.body.textContent?.includes("Letters play notes") ?? false;
    expect(shown()).toBe(false);
    const grip = document.createElement("div");
    grip.className = "sx-wave-grip sx-wave-grip-start";
    document.body.appendChild(grip);
    fireEvent.keyDown(grip, { key: "k", metaKey: true });
    grip.remove();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(shown()).toBe(true);
  });

  it("a new code region opens in the code editor; undo from its text takes back the typed burst and keeps the region", async () => {
    answerStartup();
    render(<AppShell />);
    const header = document.querySelector(".sx-track-headers")!;
    fireEvent.contextMenu(within(header as HTMLElement).getByText("Lead"));
    fireEvent.click(screen.getByText("New Code Region"));
    fireEvent.doubleClick(screen.getByText("Code", { selector: ".sx-region-title" }));
    const area = (await screen.findByLabelText("Code")) as HTMLTextAreaElement;
    const starter = area.value;
    fireEvent.change(area, { target: { value: "play 61" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 350)); });   // the 300 ms apply
    (screen.getByLabelText("Code") as HTMLTextAreaElement).focus();   // the undo comes from the text
    act(() => tauri.emit("menu", "undo"));
    expect((screen.getByLabelText("Code") as HTMLTextAreaElement).value).toBe(starter);
    expect(screen.getByText("Code", { selector: ".sx-region-title" })).toBeTruthy();
  });

  it("shows a playback notice as an error toast", async () => {
    answerStartup();
    const { setPlaybackNotice } = await import("../engine/notice");
    render(<AppShell />);
    await act(async () => setPlaybackNotice("c1: expansion stopped at the step budget"));
    expect(await screen.findByText(/expansion stopped at the step budget/)).toBeTruthy();
  });

  it("shows a Restart button once the audio engine has failed to start", async () => {
    failingEngine();
    render(<AppShell />);
    expect(await screen.findByRole("button", { name: "Restart" }, ENGINE_FAILS)).toBeTruthy();
  }, 20000);

  it("clicking Restart reserves the engine first, then asks it to restart", async () => {
    failingEngine();
    render(<AppShell />);
    fireEvent.click(await screen.findByRole("button", { name: "Restart" }, ENGINE_FAILS));
    await waitFor(() => expect(tauri.calls.some((c) => c.cmd === "engine_restart")).toBe(true));
    const order = tauri.calls.map((c) => c.cmd);
    expect(order.indexOf("engine_restart_begin")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("engine_restart_begin")).toBeLessThan(order.indexOf("engine_restart"));
  }, 20000);

  it("a running bounce refuses the restart: the engine is not restarted and the reason is shown", async () => {
    failingEngine();
    tauri.handlers.engine_restart_begin = () => { throw { kind: "refused", message: "Bounce running — finish or cancel it first" }; };
    render(<AppShell />);
    fireEvent.click(await screen.findByRole("button", { name: "Restart" }, ENGINE_FAILS));
    expect(await screen.findByText(/Bounce running/)).toBeTruthy();
    expect(tauri.callsTo("engine_restart")).toHaveLength(0);
  }, 20000);

  // This test must come before the tests that use fakeEngineBackend: the engine client keeps the
  // engine in a module-level variable, so after one of those has booted it, a failing boot never happens.
  // Reproduces the intermittent "window is not defined" error: a toast's 4 s timer outlived the
  // test (its unmount left it running), and fired after jsdom was torn down.
  it("a toast's timer is cleared when the app unmounts, so it cannot fire after the window is gone", async () => {
    failingEngine();
    tauri.handlers.engine_restart_begin = () => { throw { kind: "refused", message: "Bounce running — finish or cancel it first" }; };
    const set = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    try {
      const { unmount } = render(<AppShell />);
      fireEvent.click(await screen.findByRole("button", { name: "Restart" }, ENGINE_FAILS));
      await screen.findByText(/Bounce running/);
      const toastTimers = set.mock.calls
        .map((args, i) => ({ delay: args[1], id: set.mock.results[i].value }))
        .filter((t) => t.delay === 4000);
      expect(toastTimers.length).toBeGreaterThan(0);
      unmount();
      for (const t of toastTimers) expect(clear.mock.calls.map((c) => c[0])).toContain(t.id);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  }, 20000);

  it("restarting while a take is recorded finishes the take, as Stop does, instead of dropping it", async () => {
    answerStartup();
    fakeEngineBackend();
    tauri.handlers.engine_restart = tauri.handlers.engine_boot;
    render(<AppShell />);
    fireEvent.click(screen.getAllByTitle(/^Record/)[0]);
    await waitFor(() => expect(tauri.callsTo("transport_play").length).toBeGreaterThan(0));
    act(() => tauri.emit("engine://transport", { playing: true, run: 1, unixMs: Date.now(), bar: 0, barMs: 1e9 }));
    act(() => tauri.emit("engine://midi", { kind: "on", note: 60, velocity: 100, unixMs: Date.now() }));
    act(() => tauri.emit("engine://midi", { kind: "off", note: 60, velocity: 0, unixMs: Date.now() }));
    act(() => tauri.emit("menu", "restart-engine"));
    expect(await screen.findByText(/Recorded 1 note/, undefined, { timeout: 5000 })).toBeTruthy();
  }, 20000);

  it("with two tracks armed, one take is recorded on both", async () => {
    answerStartup();
    fakeEngineBackend();
    tauri.handlers.engine_restart = tauri.handlers.engine_boot;
    render(<AppShell />);
    const arms = await waitFor(() => {
      const found = screen.getAllByTitle(/^Record-arm/);
      expect(found.length).toBeGreaterThanOrEqual(4);
      return found;
    });
    fireEvent.click(arms[1]); // Hats: plain click arms it
    fireEvent.click(arms[3], { shiftKey: true }); // Lead: Shift-click adds it
    fireEvent.click(screen.getAllByTitle(/^Record \(R\)/)[0]);
    await waitFor(() => expect(tauri.callsTo("transport_play").length).toBeGreaterThan(0));
    act(() => tauri.emit("engine://transport", { playing: true, run: 1, unixMs: Date.now(), bar: 0, barMs: 1e9 }));
    act(() => tauri.emit("engine://midi", { kind: "on", note: 60, velocity: 100, unixMs: Date.now() }));
    act(() => tauri.emit("engine://midi", { kind: "off", note: 60, velocity: 0, unixMs: Date.now() }));
    fireEvent.click(screen.getAllByTitle(/^Stop/)[0]);
    expect(await screen.findByText(/Recorded 1 note on Hats, Lead/, undefined, { timeout: 5000 })).toBeTruthy();
  }, 20000);

  it("while recording on two armed tracks, the live drawing shows the take on both", async () => {
    answerStartup();
    fakeEngineBackend();
    render(<AppShell />);
    const arms = await waitFor(() => {
      const found = screen.getAllByTitle(/^Record-arm/);
      expect(found.length).toBeGreaterThanOrEqual(4);
      return found;
    });
    fireEvent.click(arms[1]); // Hats
    fireEvent.click(arms[3], { shiftKey: true }); // Lead
    fireEvent.click(screen.getAllByTitle(/^Record \(R\)/)[0]);
    await waitFor(() => expect(tauri.callsTo("transport_play").length).toBeGreaterThan(0));
    act(() => tauri.emit("engine://transport", { playing: true, run: 1, unixMs: Date.now(), bar: 0, barMs: 1e9 }));
    act(() => tauri.emit("engine://midi", { kind: "on", note: 60, velocity: 100, unixMs: Date.now() }));
    await waitFor(() => expect(document.querySelectorAll(".sx-rec-take")).toHaveLength(2));
  }, 20000);

  // Keep this last: it leaves a running engine in the client module, which the failure tests above need stopped.
  it("restarting from the menu while playing puts the playhead back at bar 1 before the engine is replaced", async () => {
    answerStartup();
    fakeEngineBackend();
    tauri.handlers.engine_restart = tauri.handlers.engine_boot;
    render(<AppShell />);
    fireEvent.click(screen.getAllByTitle("Play (Space)")[0]); // the transport bar's button
    await waitFor(() => expect(tauri.callsTo("transport_play")).toHaveLength(1));

    // The sequencer reports the song at position 2, right now. A very long bar keeps the position from moving on during the test.
    act(() => tauri.emit("engine://transport", { playing: true, run: 1, unixMs: Date.now(), bar: 2, barMs: 1e9 }));
    const lcd = screen.getByRole("group", { name: "Position and tempo" });
    // The display is 1-based: position 2 (bars from zero) shows as bar 3.
    await waitFor(() => expect(lcd.textContent).toMatch(/^\s*3\s/));

    act(() => tauri.emit("menu", "restart-engine"));
    await waitFor(() => expect(tauri.callsTo("engine_restart")).toHaveLength(1));
    await waitFor(() => expect(lcd.textContent).toMatch(/^\s*1\s/));
    // The old run is stopped before the new engine is up.
    const order = tauri.calls.map((c) => c.cmd);
    expect(order.indexOf("transport_stop")).toBeLessThan(order.indexOf("engine_restart"));
  }, 20000);

});
