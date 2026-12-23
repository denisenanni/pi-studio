import { describe, expect, it } from "vitest";
import { convertDialog } from "./convertText";
import { synthTrack, region } from "../test/builders";
import { emptyPattern } from "../project/types";

const r = region("c", "t", 0, 2, emptyPattern(2), { name: "Lead" });
const t = synthTrack("t", { synth: "beep", params: { release: 0.2 } });

describe("convertDialog", () => {
  it("says how many notes, the synth change, and which stored knobs no longer apply", () => {
    const d = convertDialog({ ok: true, notes: [{} as never, {} as never], bars: 2, synth: "prophet", switchSynth: true, overridden: ["release"] }, r, t);
    expect(d.refused).toBe(false);
    expect(d.lines).toEqual([
      "Lead becomes 2 notes over 2 bars. Its code is removed; one undo brings it back.",
      "The track's synth changes from beep to prophet.",
      "The track's stored release (0.2) no longer changes these notes: each note stores its own value.",
    ]);
  });

  it("a refusal lists the reasons and offers no conversion", () => {
    const d = convertDialog({ ok: false, refusals: ["note 1 at beat 0.1 is off the 16th-note grid"] }, r, t);
    expect(d.refused).toBe(true);
    expect(d.lines).toEqual(["Lead cannot become notes:", "note 1 at beat 0.1 is off the 16th-note grid"]);
  });
});
