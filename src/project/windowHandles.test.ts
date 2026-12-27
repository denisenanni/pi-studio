import { describe, expect, it } from "vitest";
import { fractionOf, limitsOf, moveHandle, stepHandle } from "./windowHandles";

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
