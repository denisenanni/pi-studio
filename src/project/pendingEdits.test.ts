import { describe, expect, it, vi } from "vitest";
import { flushPendingEdits, registerPendingEdit } from "./pendingEdits";

describe("pending edits", () => {
  it("flushing calls every registered flush once", () => {
    const a = vi.fn(), b = vi.fn();
    const offA = registerPendingEdit(a);
    const offB = registerPendingEdit(b);
    flushPendingEdits();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    offA(); offB();
  });

  it("an unregistered flush is not called", () => {
    const a = vi.fn();
    const off = registerPendingEdit(a);
    off();
    flushPendingEdits();
    expect(a).not.toHaveBeenCalled();
  });

  it("one flush that throws does not stop the others", () => {
    const bad = vi.fn(() => { throw new Error("boom"); });
    const good = vi.fn();
    const offBad = registerPendingEdit(bad);
    const offGood = registerPendingEdit(good);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    flushPendingEdits();
    expect(good).toHaveBeenCalled();
    log.mockRestore();
    offBad(); offGood();
  });
});
