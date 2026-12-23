import { describe, expect, it } from "vitest";
import { convertDialog } from "./convertText";
import { synthTrack, region, note } from "../test/builders";
import { emptyPattern } from "../project/types";

const r = region("c", "t", 0, 2, emptyPattern(2), { name: "Lead" });
const t = synthTrack("t", { synth: "beep", params: { release: 0.2 } });
const part = (synth: string, n: number) => ({ synth, notes: Array.from({ length: n }, (_, i) => note(i, 60)) });

describe("convertDialog", () => {
  it("in place: says how many notes, and which stored knob no longer applies", () => {
    const d = convertDialog({ ok: true, placement: "inPlace", bars: 2, stepsPerBar: 16, parts: [part("beep", 2)], overridden: ["release"], overriddenRandom: [], removed: [] }, r, t);
    expect(d.refused).toBe(false);
    expect(d.lines).toEqual([
      "Lead becomes 2 notes over 2 bars. Its code is removed; one undo brings it back.",
      "The track's stored release (0.2) no longer changes these notes: each note stores its own value.",
    ]);
  });

  it("a switch: names the synth change and the knobs the track loses", () => {
    const d = convertDialog({ ok: true, placement: "switch", bars: 2, stepsPerBar: 16, parts: [part("prophet", 1)], overridden: [], overriddenRandom: [], removed: ["cutoff"] }, r, t);
    expect(d.lines).toEqual([
      "Lead becomes 1 note over 2 bars. Its code is removed; one undo brings it back.",
      "The track's synth changes from beep to prophet.",
      "The track's cutoff is removed: prophet has no such knob.",
    ]);
  });

  it("new tracks: names each new track, what it copies, and that the track keeps its other regions", () => {
    const d = convertDialog({ ok: true, placement: "newTracks", bars: 2, stepsPerBar: 16, parts: [part("beep", 1), part("prophet", 2)], overridden: [], overriddenRandom: [], removed: [] }, r, t);
    expect(d.lines).toEqual([
      "Lead becomes 3 notes over 2 bars. Its code is removed; one undo brings it back.",
      "The notes go to 2 new tracks: t (beep), t (prophet).",
      "Each new track copies this track's fader, pan, effects, mute and solo, and has no knobs. This track keeps its other regions.",
    ]);
  });

  it("a random range the notes pin is reported", () => {
    const d = convertDialog({ ok: true, placement: "inPlace", bars: 1, stepsPerBar: 16, parts: [part("beep", 1)], overridden: [], overriddenRandom: ["amp"], removed: [] }, r, t);
    expect(d.lines.at(-1)).toBe("The track's random amp no longer changes these notes: each note pins its own value.");
  });

  it("a refusal lists the reasons and offers no conversion", () => {
    const d = convertDialog({ ok: false, refusals: ["note 1 at beat 0.1234567 is on no grid up to 960 steps a bar"] }, r, t);
    expect(d.refused).toBe(true);
    expect(d.lines).toEqual(["Lead cannot become notes:", "note 1 at beat 0.1234567 is on no grid up to 960 steps a bar"]);
  });
});
