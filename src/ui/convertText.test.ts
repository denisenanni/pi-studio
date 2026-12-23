import { describe, expect, it } from "vitest";
import { convertDialog } from "./convertText";
import { synthTrack, region, note } from "../test/builders";
import { emptyPattern } from "../project/types";

const r = region("c", "t", 0, 2, emptyPattern(2), { name: "Lead" });
const t = synthTrack("t", { synth: "beep", params: { release: 0.2 } });
const part = (synth: string, n: number, onTrack = true) => ({ synth, onTrack, name: onTrack ? undefined : `t (${synth})`, notes: Array.from({ length: n }, (_, i) => note(i, 60)) });

describe("convertDialog", () => {
  it("in place: the title, the body, and the stored knob that no longer applies", () => {
    const d = convertDialog({ ok: true, basis: "b", placement: "inPlace", bars: 2, stepsPerBar: 16, parts: [part("beep", 2)], overridden: ["release"], overriddenRandom: [], removed: [] }, r, t);
    expect(d).toEqual({
      refused: false,
      title: "Convert to notes?",
      body: "Lead becomes 2 notes over 2 bars. The code is removed. Undo brings it back.",
      list: ["Stored release (0.2) no longer changes these notes: each note stores its own value."],
    });
  });

  it("a switch: the synth change and the knobs the track loses", () => {
    const d = convertDialog({ ok: true, basis: "b", placement: "switch", bars: 1, stepsPerBar: 16, parts: [part("prophet", 1)], overridden: [], overriddenRandom: [], removed: ["cutoff"] }, r, t);
    expect(d.body).toBe("Lead becomes 1 note over 1 bar. The code is removed. Undo brings it back.");
    expect(d.list).toEqual([
      "The track's synth changes from beep to prophet.",
      "Removed from the track: cutoff (prophet has no such knob).",
    ]);
  });

  it("new tracks: the notes that stay, the ones that move, and what the new tracks copy", () => {
    const d = convertDialog({ ok: true, basis: "b", placement: "newTracks", bars: 2, stepsPerBar: 16, parts: [part("beep", 1), part("prophet", 2, false)], overridden: [], overriddenRandom: [], removed: [] }, r, t);
    expect(d.list).toEqual([
      "beep notes stay on this track.",
      "prophet notes go to a new track: t (prophet).",
      "New tracks copy this track's fader, pan, effects, mute and solo, but no knobs.",
    ]);
  });

  it("a random range the notes pin is named", () => {
    const d = convertDialog({ ok: true, basis: "b", placement: "inPlace", bars: 1, stepsPerBar: 16, parts: [part("beep", 1)], overridden: [], overriddenRandom: ["amp"], removed: [] }, r, t);
    expect(d.list).toEqual(["The random amp no longer changes these notes: each note pins its own value."]);
  });

  it("a refusal: the body names the region, and the reasons are the list; no conversion", () => {
    const d = convertDialog({ ok: false, refusals: ["note 2 at beat 0.1234567 is on no grid up to 960 steps a bar"] }, r, t);
    expect(d).toEqual({
      refused: true,
      title: "Convert to notes",
      body: "Lead cannot become notes.",
      list: ["note 2 at beat 0.1234567 is on no grid up to 960 steps a bar"],
    });
  });
});

describe("the Convert dialog's lists are grouped and capped", () => {
  it("a refusal over many passes: identical problems are one line; more than 8 lines end 'and N more'", () => {
    const refusals = Array.from({ length: 10 }, (_, i) => `Lead (bar ${i + 1}): pass 1: the random table did not load`);
    const d = convertDialog({ ok: false, refusals }, r, t);
    expect(d.list.length).toBeLessThanOrEqual(8);
    expect(d.list.at(-1)).toMatch(/and \d+ more/);
  });
});
