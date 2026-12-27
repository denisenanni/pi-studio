import { describe, expect, it } from "vitest";
import { dragPitch, envelopeOf, filterOf, HPF_MAX, LPF_MAX, PITCH_MAX, PITCH_PX, rateControl, rateValue, RATE_MAX, RATE_MIN, setEnvelope, setFilter, setPitch, setWindow, WINDOW_GAP, windowOf } from "./sampleRate";

describe("S3: the Rate control: speed shown positive, Reverse negates the stored rate", () => {
  it("the default speed 1 forward is no rate at all (left out of the message and the export)", () => {
    expect(rateValue(1, false)).toBeUndefined();
  });

  it("a speed is stored as is; Reverse stores it negative", () => {
    expect(rateValue(2, false)).toBe(2);
    expect(rateValue(2, true)).toBe(-2);
    expect(rateValue(1, true)).toBe(-1);
  });

  it("the speed is kept in 0.01–8 (never 0, which Sonic Pi refuses)", () => {
    expect(rateValue(0, false)).toBe(RATE_MIN);
    expect(rateValue(-3, false)).toBe(RATE_MIN);
    expect(rateValue(9, true)).toBe(-RATE_MAX);
  });

  it("the Inspector reads a stored rate back: an absent rate is 1 forward; a negative one is reversed", () => {
    expect(rateControl(undefined)).toEqual({ speed: 1, reverse: false });
    expect(rateControl(0.5)).toEqual({ speed: 0.5, reverse: false });
    expect(rateControl(-0.5)).toEqual({ speed: 0.5, reverse: true });
  });

  it("what the control shows and writes round-trips", () => {
    for (const [speed, reverse] of [[1, false], [2.5, false], [0.25, true], [8, true]] as const) {
      const v = rateValue(speed, reverse);
      expect(rateControl(v)).toEqual({ speed, reverse });
    }
  });
});

describe("S3: an empty or invalid speed entry is 1", () => {
  it("NaN (an empty number box) is speed 1", () => {
    expect(rateValue(Number.NaN, false)).toBeUndefined();
    expect(rateValue(Number.NaN, true)).toBe(-1);
  });
});

describe("S3: a stored rate outside the range shows as the range's end", () => {
  it("what is shown is what a write would store", () => {
    expect(rateControl(20)).toEqual({ speed: RATE_MAX, reverse: false });
    expect(rateControl(-0.005)).toEqual({ speed: RATE_MIN, reverse: true });
  });
});

describe("S4: Start and Finish: fractions of the sample, Start kept below Finish", () => {
  it("the default window is 0 to 1 (shown as 0% and 100%)", () => {
    expect(windowOf({})).toEqual({ start: 0, finish: 1 });
  });

  it("a value that is not the default is stored; a default is not", () => {
    expect(setWindow({}, { start: 0.25 })).toEqual({ start: 0.25 });
    expect(setWindow({ start: 0.25 }, { start: 0 })).toEqual({});
    expect(setWindow({ finish: 0.5 }, { finish: 1 })).toEqual({});
    expect(setWindow({}, { finish: 0.5 })).toEqual({ finish: 0.5 });
  });

  it("Start is kept below Finish, and Finish above Start", () => {
    expect(setWindow({ finish: 0.4 }, { start: 0.7 })).toEqual({ finish: 0.4, start: 0.4 - WINDOW_GAP });
    expect(setWindow({ start: 0.5 }, { finish: 0.3 })).toEqual({ start: 0.5, finish: 0.5 + WINDOW_GAP });
  });

  it("Start and Finish stay in 0 to 1", () => {
    expect(setWindow({}, { start: -1 })).toEqual({});
    expect(setWindow({}, { finish: 3 })).toEqual({});
  });

  it("an invalid entry leaves the window as it was", () => {
    expect(setWindow({ start: 0.25 }, { start: Number.NaN })).toEqual({ start: 0.25 });
  });

  it("the other params are kept", () => {
    expect(setWindow({ release: 0.5 }, { start: 0.1 })).toEqual({ release: 0.5, start: 0.1 });
  });
});

describe("S4: a stored window outside 0 to 1 is shown as the end it is held to", () => {
  it("what is shown is what a write would store", () => {
    expect(windowOf({ start: 1.5, finish: -2 })).toEqual({ start: 1, finish: 0 });
  });
});

describe("S5: the envelope: attack, release, decay in beats (0 = not stored); sustain auto = -1 = not stored", () => {
  it("the defaults are 0, 0, 0 and auto (-1)", () => {
    expect(envelopeOf({})).toEqual({ attack: 0, decay: 0, sustain: -1, release: 0 });
  });

  it("a beat value is stored; 0 is the default and is not", () => {
    expect(setEnvelope({}, "attack", 1)).toEqual({ attack: 1 });
    expect(setEnvelope({ attack: 1 }, "attack", 0)).toEqual({});
    expect(setEnvelope({}, "release", 0.25)).toEqual({ release: 0.25 });
    expect(setEnvelope({}, "decay", 2)).toEqual({ decay: 2 });
  });

  it("attack, release and decay are never negative", () => {
    expect(setEnvelope({ attack: 1 }, "attack", -3)).toEqual({});
  });

  it("an invalid entry leaves the envelope as it was", () => {
    expect(setEnvelope({ attack: 1 }, "attack", Number.NaN)).toEqual({ attack: 1 });
  });

  it("sustain: a value 0 or more is stored (0 is not the default); auto (negative or empty) is not", () => {
    expect(setEnvelope({}, "sustain", 0)).toEqual({ sustain: 0 });
    expect(setEnvelope({}, "sustain", 0.5)).toEqual({ sustain: 0.5 });
    expect(setEnvelope({ sustain: 0.5 }, "sustain", -1)).toEqual({});
    expect(setEnvelope({ sustain: 0.5 }, "sustain", Number.NaN)).toEqual({});
  });

  it("the other params are kept", () => {
    expect(setEnvelope({ rate: -1 }, "release", 0.5)).toEqual({ rate: -1, release: 0.5 });
  });
});

describe("S6: lowpass and highpass are MIDI notes; off is not stored (never -1)", () => {
  it("off by default, and a note is stored", () => {
    expect(filterOf({}, "lpf")).toBeUndefined();
    expect(setFilter({}, "lpf", 90)).toEqual({ lpf: 90 });
    expect(filterOf({ lpf: 90 }, "lpf")).toBe(90);
  });

  it("0, a negative value and an empty or 'off' entry are off: removed, never sent as -1", () => {
    expect(setFilter({ lpf: 90 }, "lpf", 0)).toEqual({});
    expect(setFilter({ lpf: 90 }, "lpf", -1)).toEqual({});
    expect(setFilter({ lpf: 90 }, "lpf", Number.NaN)).toEqual({});
  });

  it("the top is Sonic Pi's (lpf below 131, hpf below 119): held to 130 and 118", () => {
    expect(setFilter({}, "lpf", 500)).toEqual({ lpf: LPF_MAX });
    expect(setFilter({}, "hpf", 500)).toEqual({ hpf: HPF_MAX });
    expect(LPF_MAX).toBe(130);
    expect(HPF_MAX).toBe(118);
  });

  it("the other filter is kept", () => {
    expect(setFilter({ lpf: 90, hpf: 40 }, "lpf", 60)).toEqual({ lpf: 60, hpf: 40 });
  });
});

describe("S6: a stored filter of 0 or less is off, and a very large note is the top", () => {
  it("filterOf reads 0 and negative as off, as sampleOptions does", () => {
    expect(filterOf({ hpf: -1 }, "hpf")).toBeUndefined();
    expect(filterOf({ lpf: 0 }, "lpf")).toBeUndefined();
  });

  it("an infinite note is held to the top, like any large note", () => {
    expect(setFilter({}, "lpf", Number.POSITIVE_INFINITY)).toEqual({ lpf: LPF_MAX });
  });
});

describe("S7: pitch in semitones: the track's, and a hit's offset; 0 is not stored", () => {
  it("a pitch is stored; 0 is not", () => {
    expect(setPitch({}, 3)).toEqual({ rpitch: 3 });
    expect(setPitch({ rpitch: 3 }, 0)).toEqual({});
    expect(setPitch({ rpitch: 3, release: 0.5 }, -12)).toEqual({ rpitch: -12, release: 0.5 });
  });

  it("held to plus or minus PITCH_MAX; an invalid entry leaves it as it was", () => {
    expect(setPitch({}, 500)).toEqual({ rpitch: PITCH_MAX });
    expect(setPitch({}, -500)).toEqual({ rpitch: -PITCH_MAX });
    expect(setPitch({ rpitch: 2 }, Number.NaN)).toEqual({ rpitch: 2 });
  });

  it("a drag up is positive, a drag down negative, PITCH_PX pixels to a semitone", () => {
    expect(dragPitch(0, -2 * PITCH_PX)).toBe(2);
    expect(dragPitch(0, PITCH_PX)).toBe(-1);
    expect(dragPitch(3, 0)).toBe(3);
  });
});

describe("S7: a 3 px drag is the same size either way", () => {
  it("half a semitone rounds away from the start, up or down", () => {
    expect(dragPitch(0, -3)).toBe(1);
    expect(dragPitch(0, 3)).toBe(-1);
  });
});

describe("setWindow with the sample's gap", () => {
  it("a 5-minute sample lets Start come 20 ms below Finish; the default still keeps 1%", () => {
    const gap = 0.02 / 300;
    const typed = setWindow({ finish: 0.5 }, { start: 0.5 }, gap);
    expect(typed.start).toBeCloseTo(0.5 - gap, 12);
    expect(setWindow({ finish: 0.5 }, { start: 0.5 }).start).toBeCloseTo(0.49, 12);
  });
});
