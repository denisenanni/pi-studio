import { describe, expect, it } from "vitest";
import { fineMoveHandle, fineScale, fractionOf, FINE_GRID, limitsOf, moveHandle, stepHandle, windowGap } from "./windowHandles";

describe("moveHandle: where a dragged handle lands", () => {
  it("snaps to 0.1% and clamps to 0..1", () => {
    expect(moveHandle({ start: 0, finish: 1 }, "start", 0.2504)).toEqual({ start: 0.25, finish: 1 });
    expect(moveHandle({ start: 0, finish: 1 }, "start", -0.3)).toEqual({ start: 0, finish: 1 });
    expect(moveHandle({ start: 0, finish: 1 }, "finish", 1.4)).toEqual({ start: 0, finish: 1 });
  });

  it("Start stays at least 1% below Finish when dragged past it", () => {
    expect(moveHandle({ start: 0.25, finish: 0.75 }, "start", 0.9)).toEqual({ start: 0.74, finish: 0.75 });
  });

  it("Finish stays at least 1% above Start when dragged past it", () => {
    expect(moveHandle({ start: 0.25, finish: 0.75 }, "finish", 0.1)).toEqual({ start: 0.25, finish: 0.26 });
  });

  it("the 1% gap holds at the edges too", () => {
    expect(moveHandle({ start: 0.99, finish: 1 }, "start", 1)).toEqual({ start: 0.99, finish: 1 });
    expect(moveHandle({ start: 0, finish: 0.01 }, "finish", 0)).toEqual({ start: 0, finish: 0.01 });
  });
});

describe("stepHandle and limitsOf: keyboard moves", () => {
  it("an arrow moves 1%, Shift 10%", () => {
    expect(stepHandle({ start: 0.25, finish: 0.75 }, "start", 1, 0.01)).toEqual({ start: 0.26, finish: 0.75 });
    expect(stepHandle({ start: 0.25, finish: 0.75 }, "finish", -1, 0.1)).toEqual({ start: 0.25, finish: 0.65 });
  });

  it("Home and End go to the limit the handle can reach", () => {
    expect(limitsOf({ start: 0.25, finish: 0.75 }, "start")).toEqual({ min: 0, max: 0.74 });
    expect(limitsOf({ start: 0.25, finish: 0.75 }, "finish")).toEqual({ min: 0.26, max: 1 });
  });
});

describe("fractionOf: where a pointer is across the waveform", () => {
  it("is the pointer's place across the waveform, 0 to 1", () => {
    expect(fractionOf(50, { left: 0, width: 200 })).toBe(0.25);
    expect(fractionOf(-10, { left: 0, width: 200 })).toBe(0);
    expect(fractionOf(999, { left: 0, width: 200 })).toBe(1);
  });

  it("is 0 when the waveform has no width (it is not laid out)", () => {
    expect(fractionOf(50, { left: 0, width: 0 })).toBe(0);
  });
});

describe("the gap holds after snapping, even with stored values of more than three decimals", () => {
  it("Start dragged toward a Finish of 0.3005 stops at 0.29 (1.05% below), not 0.291", () => {
    const r = moveHandle({ start: 0.1, finish: 0.3005 }, "start", 1);
    expect(r.start).toBe(0.29);
    expect(r.finish - r.start).toBeGreaterThanOrEqual(0.01);
  });

  it("Finish dragged toward a Start of 0.1995 stops at 0.21 (1.05% above), not 0.209", () => {
    const r = moveHandle({ start: 0.1995, finish: 0.9 }, "finish", 0);
    expect(r.finish).toBe(0.21);
    expect(r.finish - r.start).toBeGreaterThanOrEqual(0.01);
  });
});

describe("a stored Finish under 1% never gives a negative Start", () => {
  it("Start stays at 0 when Finish is 0.005", () => {
    expect(moveHandle({ start: 0, finish: 0.005 }, "start", 0.5).start).toBe(0);
    expect(limitsOf({ start: 0, finish: 0.005 }, "start").max).toBe(0);
  });
});

// The handle rules as they were before fine drag: 0.1% grid, 1% gap. Old songs must still move exactly as they did.
function oldMove(w: { start: number; finish: number }, which: "start" | "finish", value: number) {
  const v = Math.min(1, Math.max(0, value));
  const snap = (x: number) => Math.round(x * 1000) / 1000;
  const startMax = (f: number) => Math.max(0, Math.floor((f - 0.01) * 1000 + 1e-9) / 1000);
  const finishMin = (s: number) => Math.ceil((s + 0.01) * 1000 - 1e-9) / 1000;
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  if (which === "start") return { start: clamp(snap(v), 0, startMax(w.finish)), finish: w.finish };
  return { start: w.start, finish: clamp(snap(v), finishMin(w.start), 1) };
}

describe("windowGap: the smaller of 1% and 20 ms", () => {
  it("is 1% for a sample of 2 s or less, and 20 ms of a longer one", () => {
    expect(windowGap(0.5)).toBe(0.01);
    expect(windowGap(2)).toBeCloseTo(0.01, 12);
    expect(windowGap(300)).toBeCloseTo(0.02 / 300, 12);   // 20 ms of a 5-minute sample
  });

  it("falls back to 1% when the length is not known", () => {
    expect(windowGap(0)).toBe(0.01);
    expect(windowGap(Number.NaN)).toBe(0.01);
  });
});

describe("old songs move exactly as before", () => {
  it("the 0.1% grid and the 1% gap give the same answer as the old rules, over many values", () => {
    const wins = [{ start: 0, finish: 1 }, { start: 0.25, finish: 0.75 }, { start: 0.123, finish: 0.456 }, { start: 0.99, finish: 1 }];
    for (const w of wins) {
      for (let i = -5; i <= 1005; i += 3) {
        const v = i / 1000 + 0.00049;
        expect(moveHandle(w, "start", v, 0.01, 0.001)).toEqual(oldMove(w, "start", v));
        expect(moveHandle(w, "finish", v, 0.01, 0.001)).toEqual(oldMove(w, "finish", v));
        expect(moveHandle(w, "start", v)).toEqual(oldMove(w, "start", v));   // the defaults are the old rules
      }
    }
  });
});

describe("a 5-minute sample: the 20 ms gap", () => {
  const gap = windowGap(300);

  it("a plain drag stops on the 0.1% grid: 0.3 s from the other handle, not 20 ms", () => {
    const w = moveHandle({ start: 0.2, finish: 0.9 }, "finish", 0.2, gap, 0.001);
    expect(w.finish - w.start).toBeGreaterThanOrEqual(gap - 1e-12);
    expect((w.finish - w.start) * 300).toBeLessThanOrEqual(0.3 + 1e-9);   // on the 0.1% grid, the nearest step up is 0.3 s
  });

  it("the gap never lets Start pass Finish", () => {
    expect(moveHandle({ start: 0.5, finish: 0.5 + gap }, "start", 1, gap, 0.001).start)
      .toBeLessThanOrEqual(0.5 + gap - gap + 1e-12);
  });
});

describe("fine drag: at most 5 ms per pixel", () => {
  const FIVE_MS = 0.005;

  it("one pixel of a 5-minute sample moves a handle 5 ms, to within the fine grid", () => {
    const before = { start: 0.2, finish: 0.9 };
    const after = fineMoveHandle(before, "finish", 1 / 300, 300, 300);   // 1 px of a 300 px waveform
    const movedSec = (after.finish - before.finish) * 300;
    expect(movedSec).toBeCloseTo(FIVE_MS, 4);
    expect(movedSec).toBeLessThanOrEqual(FIVE_MS + 300 * FINE_GRID);
  });

  it("never moves more than 5 ms per pixel, for any length and width", () => {
    for (const dur of [0.5, 2, 10, 300, 3600]) {
      for (const width of [200, 600, 1200]) {
        const w = fineMoveHandle({ start: 0.1, finish: 0.9 }, "start", 1 / width, width, dur);
        const movedMs = Math.abs(w.start - 0.1) * dur * 1000;
        // The fine grid (1e-7 of the file) is the only slack: a long file's grid step is a fraction of a millisecond.
        expect(movedMs).toBeLessThanOrEqual(5 + FINE_GRID * dur * 1000);
      }
    }
  });

  it("a short sample follows the pointer (a pixel moves less than 5 ms), so the cap does not slow it", () => {
    expect(fineScale(300, 0.5)).toBe(1);
    expect(fineMoveHandle({ start: 0.2, finish: 0.9 }, "finish", 1 / 300, 300, 0.5).finish).toBeCloseTo(0.9 + 1 / 300, 6);
  });

  it("with the length or the width unknown, a fine drag moves nothing rather than at full pointer speed", () => {
    const w = { start: 0.2, finish: 0.9 };
    expect(fineMoveHandle(w, "finish", 0.5, 300, 0)).toEqual(w);
    expect(fineMoveHandle(w, "finish", 0.5, 0, 300)).toEqual(w);
    expect(fineMoveHandle(w, "finish", 0.5, 300, Number.NaN)).toEqual(w);
  });

  it("the fine grid is 1e-7 of the file, and a fine move lands on it", () => {
    const w = fineMoveHandle({ start: 0.2, finish: 0.9 }, "finish", 1 / 300, 300, 300);
    expect(Math.round(w.finish / FINE_GRID) * FINE_GRID).toBeCloseTo(w.finish, 12);
  });

  it("a fine drag reaches the 20 ms gap that a plain drag cannot", () => {
    const w = fineMoveHandle({ start: 0.5, finish: 0.9 }, "finish", -1, 300, 300);   // dragged far down
    expect((w.finish - w.start) * 300).toBeGreaterThanOrEqual(0.02 - 1e-9);
    expect(w.finish).toBeGreaterThan(w.start);
  });
});
