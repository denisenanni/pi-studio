import { describe, expect, it } from "vitest";
import { hasOwnSound, noteNotice, resizedNote } from "./noteEdit";
import { note } from "../test/builders";
import { synthTrack } from "../test/builders";

describe("resizedNote", () => {
  const stored = { ...note(0, 60, 4), params: { sustain: 0.5, release: 0.25, amp: 0.4 } };

  it("a changed length drops the stored sustain, so the length fills the note again", () => {
    const r = resizedNote(stored, 6, 16);
    expect(r.duration).toBe(6);
    expect(r.params).toEqual({ release: 0.25, amp: 0.4 });
  });

  it("a length clamped to the pattern's end still drops the sustain", () => {
    expect(resizedNote(stored, 99, 8).duration).toBe(8);
  });

  it("a resize that changes nothing keeps the stored sustain", () => {
    expect(resizedNote(stored, 4, 16)).toBe(stored);
  });
});

describe("hasOwnSound: which notes the piano roll marks as storing their own params", () => {
  const track = synthTrack("t", { synth: "beep", params: {} });   // beep's release default is 1

  it("a stored amp of 1 alone does not mark a note: it is the note's default loudness", () => {
    expect(hasOwnSound({ ...note(0, 60), params: { amp: 1 } }, track)).toBe(false);
  });

  it("a stored value that differs from the synth's default changes the sound: marked", () => {
    expect(hasOwnSound({ ...note(0, 60), params: { amp: 1, release: 0.5 } }, track)).toBe(true);
  });

  it("an amp above 1 changes the sound: marked", () => {
    expect(hasOwnSound({ ...note(0, 60), params: { amp: 2 } }, track)).toBe(true);
  });

  it("a stored value equal to the default, with no track knob to override, is not marked", () => {
    expect(hasOwnSound({ ...note(0, 60), params: { amp: 1, release: 1 } }, track)).toBe(false);
  });

  it("a note that overrides a track knob is marked, even when its value is the default", () => {
    const knobbed = synthTrack("t", { synth: "beep", params: { release: 1 } });
    expect(hasOwnSound({ ...note(0, 60), params: { amp: 1, release: 1 } }, knobbed)).toBe(true);
  });
});

describe("noteNotice", () => {
  const track = synthTrack("t", { params: { release: 0.2, cutoff: 80 } });

  it("names each stored knob the note carries its own value for", () => {
    const n = { ...note(0, 60), params: { release: 0.5, amp: 0.3 } };
    expect(noteNotice(n, track)).toBe("The track's stored release (0.2) no longer changes this note: it stores its own value.");
  });

  it("a random range the note pins is named too", () => {
    const rt = synthTrack("t", { params: {}, rrandParams: { amp: [0.5, 1] } });
    const n = { ...note(0, 60), params: { amp: 1 }, rrandParams: { amp: [1, 1] as [number, number] } };
    expect(noteNotice(n, rt)).toBe("The track's random amp no longer changes this note: it pins its own value.");
  });

  it("a note with no stored param its track also has has no notice", () => {
    expect(noteNotice(note(0, 60), track)).toBeNull();
    expect(noteNotice({ ...note(0, 60), params: { amp: 0.3 } }, track)).toBeNull();
  });
});
