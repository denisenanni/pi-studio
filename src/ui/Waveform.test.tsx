// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { playLabel, Waveform, type WaveView } from "./Waveform";
import type { WindowState } from "../project/sampleWindow";
import type { SampleWave } from "../engine/sampleAudio";

afterEach(cleanup);

const peaks = (n = 512) => ({ min: new Float32Array(n).fill(-0.5), max: new Float32Array(n).fill(0.5) });
const wave = (channels = 1): SampleWave => ({ duration: 1, channels, peaks: Array.from({ length: channels }, () => peaks()) });
const state = (over: Partial<WindowState> = {}): WindowState => ({
  start: 0, finish: 1, reverse: false, lock: {}, heard: { from: 0, to: 1, reverse: false }, band: null, notes: [], ...over,
});
const ready = (s: WindowState, channels = 1): WaveView => ({ kind: "ready", wave: wave(channels), state: s });

describe("Waveform: the states it can be in", () => {
  it("says the engine is not running", () => {
    render(<Waveform view={{ kind: "engine" }} />);
    expect(screen.getByText(/audio engine is not running/)).toBeTruthy();
  });

  it("says it is loading", () => {
    render(<Waveform view={{ kind: "loading" }} />);
    expect(screen.getByText(/Loading the waveform/)).toBeTruthy();
  });

  it("an unknown sample name says the track is silent", () => {
    render(<Waveform view={{ kind: "unknown", name: "nope" }} />);
    expect(screen.getByText(/Waveform unavailable: nope is not in the engine's samples. The track is silent./)).toBeTruthy();
  });

  it("a read or decode failure says what failed", () => {
    render(<Waveform view={{ kind: "error", message: "loading took more than 10 s" }} />);
    expect(screen.getByText(/loading took more than 10 s/)).toBeTruthy();
  });

  it("a read or decode failure does not say the track is silent (the engine still plays a known sample)", () => {
    const { container } = render(<Waveform view={{ kind: "error", message: "loading took more than 10 s" }} />);
    expect(container.textContent).not.toMatch(/silent/);
  });
});

describe("Waveform: drawing", () => {
  it("draws one lane for a mono sample and two for a stereo one", () => {
    const { container, unmount } = render(<Waveform view={ready(state(), 1)} />);
    expect(container.querySelectorAll("path.sx-wave-peak")).toHaveLength(1);
    unmount();
    const stereo = render(<Waveform view={ready(state(), 2)} />);
    expect(stereo.container.querySelectorAll("path.sx-wave-peak")).toHaveLength(2);
  });

  it("dims outside the part that plays", () => {
    const { container } = render(<Waveform view={ready(state({ heard: { from: 0.25, to: 0.75, reverse: false } }))} />);
    const dims = container.querySelectorAll("rect.sx-wave-dim");
    expect(dims[0].getAttribute("width")).toBe(String(0.25 * 200));
    expect(dims[1].getAttribute("x")).toBe(String(0.75 * 200));
  });

  it("a random Start: full dim outside what some draw may play, a light dim where only some draws play", () => {
    const band = { possible: { from: 0, to: 0.75 }, sure: { from: 0.5, to: 0.75 } };
    const { container } = render(<Waveform view={ready(state({ band, heard: null, lock: { start: "random 0–50%" } }))} />);
    const full = container.querySelectorAll("rect.sx-wave-dim");
    expect(full.length).toBe(2);
    expect(full[1].getAttribute("x")).toBe(String(0.75 * 200));
    const light = container.querySelectorAll("rect.sx-wave-dim-partial");
    expect(light.length).toBe(2);
    expect(light[0].getAttribute("x")).toBe("0");
    expect(light[0].getAttribute("width")).toBe(String(0.5 * 200));
    expect(light[1].getAttribute("width")).toBe("0");
  });

  it("a range that cannot be drawn: nothing is dimmed and no edge is drawn", () => {
    const band = { possible: null, sure: null };
    const { container } = render(<Waveform view={ready(state({ band, heard: null, notes: ["Start and Finish meet in some draws, so no part is marked."] }))} />);
    expect(container.querySelectorAll("rect.sx-wave-dim").length).toBe(0);
    expect(container.querySelectorAll("line.sx-wave-edge").length).toBe(0);
    expect(container.textContent).toMatch(/no part is marked/);
  });

  it("the lock shows the real range, with its handle", () => {
    const { container } = render(<Waveform view={ready(state({ band: { possible: { from: 0.1, to: 0.9 }, sure: { from: 0.1, to: 0.6 } }, heard: null, lock: { finish: "random 60–90%" } }))} />);
    expect(container.querySelector(".sx-wave-lock")!.textContent).toBe("Finish: random 60–90%");
  });

  it("a random range draws its direction across the sure part, and no start marker", () => {
    const band = { possible: { from: 0, to: 0.75 }, sure: { from: 0.5, to: 0.75 } };
    const { container } = render(<Waveform view={ready(state({ band, heard: null, reverse: false }))} />);
    expect(container.querySelectorAll("path.sx-wave-chevron").length).toBe(4);
    expect(container.querySelector("rect.sx-wave-start")).toBeNull();
  });

  it("when the part is not one known value, dims only outside the window", () => {
    const { container } = render(<Waveform view={ready(state({ start: 0.1, finish: 0.6, heard: null }))} />);
    const dims = container.querySelectorAll("rect.sx-wave-dim");
    expect(dims[0].getAttribute("width")).toBe(String(0.1 * 200));
    expect(dims[1].getAttribute("x")).toBe(String(0.6 * 200));
  });

  it("marks Start and Finish with edges", () => {
    const { container } = render(<Waveform view={ready(state({ start: 0.2, finish: 0.8 }))} />);
    const edges = container.querySelectorAll("line.sx-wave-edge");
    expect(edges[0].getAttribute("x1")).toBe(String(0.2 * 200));
    expect(edges[1].getAttribute("x1")).toBe(String(0.8 * 200));
  });

  it("backwards: the start marker sits at Finish, and the chevrons point left", () => {
    const { container } = render(<Waveform view={ready(state({ reverse: true, heard: { from: 0.25, to: 0.75, reverse: true } }))} />);
    expect(container.querySelector("rect.sx-wave-start")!.getAttribute("x")).toBe(String(0.75 * 200 - 1.5));
    const chevrons = [...container.querySelectorAll("path.sx-wave-chevron")];
    expect(chevrons.length).toBe(4);
    // a left-pointing chevron has its tip (the middle point) left of its two ends
    const tip = chevrons[0].getAttribute("d")!.split(" ").slice(0, 4).join(" ");
    expect(tip).toMatch(/^M\d/);
    const pts = chevrons[0].getAttribute("d")!.match(/[ML]([\d.-]+) ([\d.-]+)/g)!.map((s) => Number(s.slice(1).split(" ")[0]));
    expect(pts[1]).toBeLessThan(pts[0]);
  });

  it("forwards: the start marker sits at Start, and the chevrons point right", () => {
    const { container } = render(<Waveform view={ready(state({ reverse: false, heard: { from: 0.25, to: 0.75, reverse: false } }))} />);
    expect(container.querySelector("rect.sx-wave-start")!.getAttribute("x")).toBe(String(0.25 * 200 - 1.5));
    const d = container.querySelector("path.sx-wave-chevron")!.getAttribute("d")!;
    const pts = d.match(/[ML]([\d.-]+) ([\d.-]+)/g)!.map((s) => Number(s.slice(1).split(" ")[0]));
    expect(pts[1]).toBeGreaterThan(pts[0]);
  });

  it("no start marker or chevrons when the direction is not one value", () => {
    const { container } = render(<Waveform view={ready(state({ reverse: null, heard: null }))} />);
    expect(container.querySelector("rect.sx-wave-start")).toBeNull();
    expect(container.querySelector("path.sx-wave-chevron")).toBeNull();
  });
});

describe("Waveform: what it says", () => {
  it("the label names the part in the order it plays (backwards: Finish first)", () => {
    expect(playLabel(state({ reverse: true, heard: { from: 0.25, to: 0.75, reverse: true } }))).toBe("Plays backwards: 75% → 25%");
    expect(playLabel(state({ reverse: false, heard: { from: 0.25, to: 0.75, reverse: false } }))).toBe("Plays forwards: 25% → 75%");
  });

  it("an envelope that ends the sound early shows the shorter part", () => {
    expect(playLabel(state({ heard: { from: 0, to: 0.0713, reverse: false } }))).toBe("Plays forwards: 0% → 7.1%");
  });

  it("no label when no one part plays", () => {
    expect(playLabel(state({ heard: null, reverse: null }))).toBe("");
  });

  it("shows why each locked handle cannot move, and the notes", () => {
    render(<Waveform view={ready(state({
      lock: { start: "Start is a random range", finish: "Finish is a random range" },
      notes: ["Some hits set their own Start or Finish: the handles change the track's values only."],
    }))} />);
    expect(screen.getByText("Start: Start is a random range")).toBeTruthy();
    expect(screen.getByText("Finish: Finish is a random range")).toBeTruthy();
    expect(screen.getByText(/Some hits set their own Start or Finish/)).toBeTruthy();
  });
});
