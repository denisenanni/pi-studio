import { describe, expect, it } from "vitest";
import samplerArgs from "./fixtures/sampler-args.json";
import { chooseSampler } from "./sampleControls";

describe("chooseSampler: the player Sonic Pi 4.6.0 picks for a sample call", () => {
  it("the simple list is Sonic Pi's own (fixture from lang/sound.rb:75)", () => {
    expect(samplerArgs.simple).toHaveLength(32);
    expect(samplerArgs.simple).toContain("beat_stretch");
    expect(samplerArgs.simple).not.toContain("start");
  });

  it.each([
    [[], 1, "basic_mono_player"],
    [[], 2, "basic_stereo_player"],
    [["rate", "rpitch", "beat_stretch"], 1, "basic_mono_player"],
    [["attack", "decay", "sustain", "release"], 2, "basic_stereo_player"],
    [["lpf", "hpf", "cutoff"], 1, "basic_mono_player"],
    [["start"], 1, "mono_player"],
    [["finish"], 2, "stereo_player"],
    [["start", "finish"], 1, "mono_player"],
    [["rate", "start"], 2, "stereo_player"],
    [["pitch"], 1, "mono_player"],
    [["amp", "release", "norm"], 2, "stereo_player"],
  ] as const)("keys %j on %i channel(s) -> %s", (keys, channels, expected) => {
    expect(chooseSampler(keys, channels)).toBe(expected);
  });

  it("every key on the simple list keeps the basic player", () => {
    for (const k of samplerArgs.simple) expect(chooseSampler([k], 1)).toBe("basic_mono_player");
  });
});

import { existsSync } from "node:fs";
import { synthdefDefaults } from "../test/scsyndef";
import { SAMPLE_DEFAULTS, sampleOptions, sampleSend, sendValues } from "./sampleControls";
import { stretchRate } from "./stretch";
import { notePattern, project, synthTrack } from "../test/builders";
import type { Track } from "./types";

const SYNTHDEFS = "src-tauri/resources/engine/synthdefs";
function compiled(name: string) {
  const path = `${SYNTHDEFS}/sonic-pi-${name}.scsyndef`;
  if (!existsSync(path)) throw new Error(`${path} is missing: run scripts/fetch-engine.sh`);
  return synthdefDefaults(path, `sonic-pi-${name}`);
}

describe("defaults", () => {
  it("the basic players' compiled defaults match what is left out (attack, decay, sustain, release, rate, amp)", () => {
    for (const name of ["basic_mono_player", "basic_stereo_player"]) {
      const d = compiled(name);
      expect({ attack: d.attack, decay: d.decay, sustain: d.sustain, release: d.release, rate: d.rate, amp: d.amp })
        .toEqual({ attack: 0, decay: 0, sustain: -1, release: 0, rate: 1, amp: 1 });
    }
  });

  it("the basic players' filters are compiled to 0, which is off (never sent as -1)", () => {
    expect(compiled("basic_mono_player").lpf).toBe(0);
    expect(compiled("basic_mono_player").hpf).toBe(0);
  });

  it("MonoPlayer's start and finish (synthinfo.rb:5048) match the compiled complex player", () => {
    const d = compiled("mono_player");
    expect({ start: d.start, finish: d.finish, decay: d.decay, sustain: d.sustain, release: d.release })
      .toEqual({ start: SAMPLE_DEFAULTS.start, finish: SAMPLE_DEFAULTS.finish, decay: SAMPLE_DEFAULTS.decay, sustain: SAMPLE_DEFAULTS.sustain, release: SAMPLE_DEFAULTS.release });
  });
});

const song = project([synthTrack("t1", { kind: "sample", sample: "bd_haus" } as Partial<Track>)], []);
const tr = (params: Record<string, number> = {}, over: Partial<Track> = {}): Track =>
  ({ ...synthTrack("t1", { kind: "sample", sample: "bd_haus" } as Partial<Track>), params, ...over });
const pat = (bars = 1) => notePattern(bars, []);
const stretch = { stretch: true } as Partial<Track>;

describe("sampleOptions: non-default options only", () => {
  it("a track at its defaults sends no sample options", () => {
    expect(sampleOptions(tr(), pat(), {}, song)).toEqual({});
  });

  it("defaults are left out; values are kept", () => {
    expect(sampleOptions(tr({ rate: 1, attack: 0, sustain: -1, release: 0.5 }), pat(), {}, song)).toEqual({ release: 0.5 });
  });

  it("lpf and hpf: never -1 (or 0), and a value is sent", () => {
    expect(sampleOptions(tr({ lpf: -1, hpf: -1 }), pat(), {}, song)).toEqual({});
    expect(sampleOptions(tr({ lpf: 0 }), pat(), {}, song)).toEqual({});
    expect(sampleOptions(tr({ lpf: 90, hpf: 40 }), pat(), {}, song)).toEqual({ lpf: 90, hpf: 40 });
  });

  it("rpitch is the track's pitch plus the hit's offset; zero is left out", () => {
    expect(sampleOptions(tr({ rpitch: 2 }), pat(), { rpitch: -5 }, song)).toEqual({ rpitch: -3 });
    expect(sampleOptions(tr({ rpitch: 2 }), pat(), { rpitch: -2 }, song)).toEqual({});
  });

  it("beat_stretch only when the track stretches, and then the pattern's beats", () => {
    expect(sampleOptions(tr({}, stretch), pat(2), {}, song)).toEqual({ beat_stretch: 8 });
    expect(sampleOptions(tr({}, { stretch: false }), pat(2), {}, song)).toEqual({});
  });

  it("the hit's own amp is sent unless it is 1", () => {
    expect(sampleOptions(tr(), pat(), { amp: 0.5 }, song)).toEqual({ amp: 0.5 });
    expect(sampleOptions(tr(), pat(), { amp: 1 }, song)).toEqual({});
  });
});

describe("sendValues: Sonic Pi's normalisation", () => {
  it("a stretched sample sends the rate the old stretch code sent (sample length over pattern length)", () => {
    const p = pat(1);
    const dur = 0.7;   // seconds
    const raw = sampleOptions(tr({}, stretch), p, {}, song);
    const mine = sendValues(raw, dur, 120).rate;
    expect(mine).toBeCloseTo(stretchRate(dur, p, song), 12);
  });

  it("a negative rate stays negative through beat_stretch and rpitch", () => {
    const raw = { rate: -0.5, beat_stretch: 4, rpitch: 12 };
    const v = sendValues(raw, 2, 120).rate;
    expect(v).toBeCloseTo(-0.5 * (1 / 4) * (120 / (60 / 2)) * 2, 12);
    expect(v).toBeLessThan(0);
  });

  it("rpitch 12 doubles the rate; rpitch is never sent", () => {
    expect(sendValues({ rpitch: 12 }, 1, 120)).toEqual({ rate: 2 });
  });

  it("envelope times pass through in beats", () => {
    expect(sendValues({ attack: 1, release: 0.25 }, 1, 120)).toEqual({ attack: 1, release: 0.25 });
  });
});

describe("sampleSend: the player and the values for one hit", () => {
  const facts = { frames: 44100, sample_rate: 44100, channels: 2 };
  it("basic stereo for a rate; the complex stereo player once start is set", () => {
    expect(sampleSend(tr({ rate: 2 }), pat(), {}, song, facts).synthdef).toBe("sonic-pi-basic_stereo_player");
    expect(sampleSend(tr({ start: 0.25 }), pat(), {}, song, facts).synthdef).toBe("sonic-pi-stereo_player");
  });

  it("a random range on a key counts for the player, as it does in the .rb call", () => {
    expect(sampleSend(tr(), pat(), {}, song, facts, ["finish"]).synthdef).toBe("sonic-pi-stereo_player");
  });
});

describe("review: a hit's own value overrides the track's", () => {
  it("a hit rate equal to the default overrides a track rate (sent and exported: nothing)", () => {
    expect(sampleOptions(tr({ rate: 2 }), pat(), { rate: 1 }, song)).toEqual({});
  });

  it("a hit filter that is off overrides a track filter", () => {
    expect(sampleOptions(tr({ lpf: 60 }), pat(), { lpf: 0 }, song)).toEqual({});
    expect(sampleOptions(tr({ hpf: 40 }), pat(), { hpf: -1 }, song)).toEqual({});
  });
});

describe("review: loop stretch with a random rate", () => {
  it("a random rate is not folded into the rate: the stretch goes in rateFactor, applied after the draw", () => {
    const p = pat(1);
    const withRandom = tr({}, { stretch: true, rrandParams: { rate: [0.5, 2] } });
    const send = sampleSend(withRandom, p, {}, song, { frames: 0.7 * 44100, sample_rate: 44100, channels: 1 }, ["rate"]);
    expect(send.params).not.toHaveProperty("rate");
    expect(send.rateFactor).toBeCloseTo(stretchRate(0.7, p, song), 12);
  });

  it("without a random rate, the stretch stays folded into rate and rateFactor is absent", () => {
    const send = sampleSend(tr({}, stretch), pat(1), {}, song, { frames: 0.7 * 44100, sample_rate: 44100, channels: 1 });
    expect(send.rateFactor).toBeUndefined();
    expect(send.params.rate).toBeCloseTo(stretchRate(0.7, pat(1), song), 12);
  });
});

describe("review: reverse with a random rate", () => {
  it("a reversed track with a random rate sends the draw negative (the sign is a factor on the draw)", () => {
    const rev = tr({ rate: -0.5 }, { rrandParams: { rate: [0.8, 1.2] } });
    const send = sampleSend(rev, pat(), {}, song, { frames: 44100, sample_rate: 44100, channels: 1 }, ["rate"]);
    expect(send.rateFactor).toBe(-1);
    expect(send.params).not.toHaveProperty("rate");
  });
});

describe("S7: the pitch sum, in the message and the rate (track +2 with hit -5 is -3)", () => {
  const mono = { frames: 44100, sample_rate: 44100, channels: 1 };
  const rateOf = (track: Track, hit: Record<string, number>) => sampleSend(track, pat(), hit, song, mono).params.rate ?? 1;

  it("no offset: no rate change", () => {
    expect(rateOf(tr(), {})).toBe(1);
    expect(rateOf(tr({ rpitch: 0 }), { rpitch: 0 })).toBe(1);
  });

  it("a hit's +3 and -12", () => {
    expect(rateOf(tr(), { rpitch: 3 })).toBeCloseTo(2 ** (3 / 12), 12);
    expect(rateOf(tr(), { rpitch: -12 })).toBeCloseTo(0.5, 12);
  });

  it("the track's +2 with the hit's -5 is -3 semitones", () => {
    expect(rateOf(tr({ rpitch: 2 }), { rpitch: -5 })).toBeCloseTo(2 ** (-3 / 12), 12);
  });

  it("rpitch is never sent to the engine", () => {
    expect(sampleSend(tr(), pat(), { rpitch: 3 }, song, mono).params).not.toHaveProperty("rpitch");
  });
});

describe("S7: the track's pitch and a hit's offset sum within the pitch range", () => {
  it("48 and 48 are held to 48, and -48 and -30 to -48: the most either way", () => {
    expect(sampleOptions(tr({ rpitch: 48 }), pat(), { rpitch: 48 }, song)).toEqual({ rpitch: 48 });
    expect(sampleOptions(tr({ rpitch: -48 }), pat(), { rpitch: -30 }, song)).toEqual({ rpitch: -48 });
  });
});
