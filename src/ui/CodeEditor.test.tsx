// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeEditor, APPLY_MS } from "./CodeEditor";
import { newSeed } from "../code/ghost";
import { flushPendingEdits } from "../project/pendingEdits";
import { randomTable, type TableState } from "../code/randomTable";
import { notePattern, project, region, synthTrack } from "../test/builders";
import { reducer, type Action, type StoreState } from "../project/store";
import type { Project, Region } from "../project/types";

const codeOf = (source: string, seed = 5): Region => region("c", "lead", 0, 4, notePattern(1, []), {
  code: { source, valid: source, seed },
});
const proj = (r: Region): Project => project([synthTrack("lead")], [r]);

function mount(r: Region, dispatch = vi.fn()) {
  const p = proj(r);
  const ui = (rg: Region) => <CodeEditor key={rg.id} project={proj(rg)} region={rg} track={p.tracks[0]} dispatch={dispatch} />;
  const view = render(ui(r));
  return { dispatch, view, ui, text: () => screen.getByLabelText("Code") as HTMLTextAreaElement };
}
const typed = (dispatch: ReturnType<typeof vi.fn>) =>
  dispatch.mock.calls.map(([a]) => a as Action).filter((a) => a.type === "setCode");

const setTable = (st: TableState) => (randomTable as unknown as { set(s: TableState): void }).set(st);
let load: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  load = vi.spyOn(randomTable, "load").mockResolvedValue();   // no fetch in tests
});
afterEach(() => { cleanup(); vi.useRealTimers(); load.mockRestore(); setTable({ status: "idle" }); });

describe("code editor: when typed text reaches the project", () => {
  it("a burst of typing sends one setCode, 300 ms after the last key", () => {
    const { dispatch, text } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 6" } });
    fireEvent.change(text(), { target: { value: "play 61" } });
    fireEvent.change(text(), { target: { value: "play 62" } });
    act(() => { vi.advanceTimersByTime(APPLY_MS - 1); });
    expect(typed(dispatch)).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(1); });
    expect(typed(dispatch)).toEqual([{ type: "setCode", regionId: "c", source: "play 62" }]);
  });

  it("a pause between two bursts makes two setCode actions (two undo steps)", () => {
    const { dispatch, text } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 61" } });
    act(() => { vi.advanceTimersByTime(APPLY_MS); });
    fireEvent.change(text(), { target: { value: "play 62" } });
    act(() => { vi.advanceTimersByTime(APPLY_MS); });
    expect(typed(dispatch)).toHaveLength(2);
  });

  it("unmounting sends the text that is still waiting", () => {
    const { dispatch, text, view } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 65" } });
    view.unmount();
    expect(typed(dispatch)).toEqual([{ type: "setCode", regionId: "c", source: "play 65" }]);
  });

  it("switching to another region sends the old region's text to the old region", () => {
    const { dispatch, text, view, ui } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 66" } });
    view.rerender(ui(codeOf("play 70") && { ...codeOf("play 70"), id: "d" }));
    expect(typed(dispatch)).toEqual([{ type: "setCode", regionId: "c", source: "play 66" }]);
  });

  it("the registered flush (save, play, bounce, export) sends the text at once, synchronously", () => {
    const { dispatch, text } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 67" } });
    flushPendingEdits();
    expect(typed(dispatch)).toEqual([{ type: "setCode", regionId: "c", source: "play 67" }]);
    act(() => { vi.advanceTimersByTime(APPLY_MS * 2); });
    expect(typed(dispatch)).toHaveLength(1);   // not sent twice
  });

  it("changing the pass sends the text first, then the pass", () => {
    const { dispatch, text } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 68" } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
    expect(dispatch.mock.calls.map(([a]) => (a as Action).type)).toEqual(["setCode", "updatePattern"]);
    const pass = dispatch.mock.calls[1][0] as Extract<Action, { type: "updatePattern" }>;
    expect(pass.pattern.bars).toBe(2);
    expect(pass.pattern.notes).toEqual([]);
  });
});

describe("code editor: status and seed", () => {
  it("says the region is silent when the saved code no longer parses either", () => {
    mount(codeOf("play :c#4"));
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "play :c#4 " } });
    act(() => { vi.advanceTimersByTime(APPLY_MS); });
    const text = screen.getByRole("status").textContent;
    expect(text).toMatch(/write :cs4/);
    expect(text).toMatch(/Silent until it is valid/);
    expect(text).not.toMatch(/keeps playing/);
  });

  it("a parse error shows its line and column, and says the last valid code keeps playing", () => {
    const { text } = mount(codeOf("play 60"));
    fireEvent.change(text(), { target: { value: "play 6 +" } });
    expect(screen.getByRole("status").textContent).toMatch(/Not valid yet: 1:\d+/);
    expect(screen.getByRole("status").textContent).toMatch(/last valid code keeps playing/);
  });

  it("code that has never been valid says the region is silent", () => {
    const never = { ...codeOf("play +"), code: { source: "play +", valid: null, seed: 5 } };
    mount(never);
    expect(screen.getByRole("status").textContent).toMatch(/Silent until it is valid/);
  });

  it("New seed sends a different seed for this region", () => {
    const { dispatch } = mount(codeOf("play 60", 5));
    fireEvent.click(screen.getByRole("button", { name: "New seed" }));
    const a = dispatch.mock.calls.find(([x]) => (x as Action).type === "setCodeSeed")![0] as Extract<Action, { type: "setCodeSeed" }>;
    expect(a.regionId).toBe("c");
    expect(a.seed).not.toBe(5);
    expect(Number.isInteger(a.seed)).toBe(true);
  });

  it("newSeed never returns the previous seed", () => {
    for (let i = 0; i < 50; i++) expect(newSeed(7)).not.toBe(7);
  });

  it("ghost notes are drawn one per note the code plays, and are not interactive", () => {
    // Four bars, one-bar passes: the loop's four notes in each of four passes.
    const { view } = mount(codeOf("4.times do\n  play 60\n  sleep 1\nend"));
    const notes = view.container.querySelectorAll(".sx-ghost-note");
    expect(notes).toHaveLength(16);
    expect(view.container.querySelector(".sx-ghost")?.getAttribute("pointer-events")).toBe("none");
  });
});

// The real reducer, so a flush can be checked against the project a save or play would read.
function Live({ start, onRender }: { start: StoreState; onRender: (p: Project) => void }) {
  const [state, dispatch] = useReducer(reducer, start);
  onRender(state.project);
  const r = state.project.regions.find((x) => x.id === "c")!;
  return <CodeEditor project={state.project} region={r} track={state.project.tracks[0]} dispatch={dispatch} />;
}

describe("code editor: a flush makes the project current at once", () => {
  it("right after a flush (before a save or play runs), the project already has the typed code", () => {
    let latest: Project | null = null;
    const start: StoreState = { project: proj(codeOf("play 60")), selection: { trackId: "lead", regionIds: [] }, undo: [], redo: [] };
    render(<Live start={start} onRender={(p) => { latest = p; }} />);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "play 69" } });
    act(() => {
      flushPendingEdits();
      expect(latest!.regions[0].code!.source).toBe("play 69");
    });
  });
});

describe("code editor: the random table", () => {
  it("code that draws numbers asks for the table itself, without a Play", () => {
    mount(codeOf("play rrand(60, 72)"));
    expect(load).toHaveBeenCalled();
  });

  it("when the table did not load, the status says so, rather than preparing forever", () => {
    setTable({ status: "error", message: "no table file" });
    mount(codeOf("play rrand(60, 72)"));
    expect(screen.getByRole("status").textContent).toMatch(/did not load: no table file/);
  });

  it("when the installed Sonic Pi has no table, the region says random functions need Sonic Pi", () => {
    setTable({ status: "error", message: "Random functions need Sonic Pi installed on this Mac" });
    mount(codeOf("play rrand(60, 72)"));
    expect(screen.getByRole("status").textContent).toBe("Random functions need Sonic Pi installed on this Mac");
  });

  it("code that draws nothing is not held up by the table", () => {
    setTable({ status: "error", message: "no table file" });
    mount(codeOf("play 60"));
    expect(screen.getByRole("status").textContent).toMatch(/Valid\./);
  });
});

describe("code editor: the apply timer commits at once too", () => {
  it("when the 300 ms timer sends a burst, the project has it before the next read (a save in that gap keeps it)", () => {
    let latest: Project | null = null;
    const start: StoreState = { project: proj(codeOf("play 60")), selection: { trackId: "lead", regionIds: [] }, undo: [], redo: [] };
    vi.useFakeTimers();
    render(<Live start={start} onRender={(p) => { latest = p; }} />);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "play 70" } });
    act(() => {
      vi.advanceTimersByTime(APPLY_MS);
      expect(latest!.regions[0].code!.source).toBe("play 70");
    });
  });
});

describe("convert to notes", () => {
  const ready = { status: "ready" as const, table: new Float64Array(441000) };
  const withKnob = (source: string) => {
    const r = codeOf(source);
    const t = { ...synthTrack("lead"), params: { release: 0.2 } };
    const p = project([t], [r]);
    const dispatch = vi.fn();
    render(<CodeEditor key={r.id} project={p} region={r} track={t} dispatch={dispatch} />);
    return dispatch;
  };

  it("the dialog names the stored knob that no longer applies, and Convert dispatches the conversion", () => {
    setTable(ready);
    const dispatch = withKnob("play 60");
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    const dialog = screen.getByRole("dialog", { name: "Convert to notes?" });
    expect(dialog.textContent).toMatch(/Stored release \(0\.2\) no longer changes these notes/);
    fireEvent.click(screen.getByRole("button", { name: "Convert" }));
    const sent = dispatch.mock.calls.map(([a]) => a as Action).find((a) => a.type === "convertCodeToNotes");
    expect(sent).toMatchObject({ type: "convertCodeToNotes", regionId: "c" });
  });

  it("converts the code as typed, even before the edit is saved", () => {
    setTable(ready);
    const r = codeOf("play 60");
    const t = { ...synthTrack("lead"), params: { release: 0.2 } };
    const dispatch = vi.fn();
    const view = render(<CodeEditor key={r.id} project={project([t], [r])} region={r} track={t} dispatch={dispatch} />);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "play 72" } });
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    // Opening the dialog sent the typed code to the store; the parent then passes the region with that code.
    const typedRegion = { ...r, code: { ...r.code!, source: "play 72", valid: "play 72" } };
    view.rerender(<CodeEditor key={r.id} project={project([t], [typedRegion])} region={typedRegion} track={t} dispatch={dispatch} />);
    fireEvent.click(screen.getByRole("button", { name: "Convert" }));
    const sent = dispatch.mock.calls.map(([a]) => a as Action).find((a) => a.type === "convertCodeToNotes");
    // The region is 4 bars and its pass is 1: the typed `play 72` is one note in each of the 4 passes.
    expect(sent?.type === "convertCodeToNotes" && sent.conversion.ok && sent.conversion.parts[0].notes.map((n) => n.note)).toEqual([72, 72, 72, 72]);
  });

  it("if the song changed while the dialog was open, Convert converts nothing and says so", () => {
    setTable(ready);
    const r = codeOf("play 60");
    const t = { ...synthTrack("lead"), params: { release: 0.2 } };
    const dispatch = vi.fn();
    const view = render(<CodeEditor key={r.id} project={project([t], [r])} region={r} track={t} dispatch={dispatch} />);
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    const changed = { ...t, params: { release: 0.9 } };
    view.rerender(<CodeEditor key={r.id} project={project([changed], [r])} region={r} track={changed} dispatch={dispatch} />);
    fireEvent.click(screen.getByRole("button", { name: "Convert" }));
    expect(dispatch.mock.calls.some(([a]) => (a as Action).type === "convertCodeToNotes")).toBe(false);
    expect(screen.getByRole("status").textContent).toMatch(/The song changed while the dialog was open: convert again/);
  });

  it("the dialog is modal: Esc cancels and converts nothing; Enter converts", () => {
    setTable(ready);
    const dispatch = withKnob("play 60");
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch.mock.calls.some(([a]) => (a as Action).type === "convertCodeToNotes")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(dispatch.mock.calls.some(([a]) => (a as Action).type === "convertCodeToNotes")).toBe(true);
  });

  it("a draft that does not parse is refused, not converted from the last valid code", () => {
    setTable(ready);
    withKnob("play 60");
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "play 6(" } });
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    expect(screen.getByRole("dialog", { name: "Convert to notes" }).textContent).toMatch(/does not parse: fix it first/);
    expect(screen.queryByRole("button", { name: "Convert" })).toBeNull();
  });

  it("a refusal says why, and offers no Convert", () => {
    setTable({ status: "idle" });
    withKnob("play 60");
    fireEvent.click(screen.getByRole("button", { name: "Convert to notes" }));
    const dialog = screen.getByRole("dialog", { name: "Convert to notes" });
    expect(dialog.textContent).toMatch(/random table is not loaded yet/);
    expect(screen.queryByRole("button", { name: "Convert" })).toBeNull();
  });
});
