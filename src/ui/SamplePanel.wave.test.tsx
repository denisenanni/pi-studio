// @vitest-environment jsdom
// The waveform's state in the panel: loading, a name the engine does not know, and a ready sample.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { project, sampleTrack } from "../test/builders";
import { useSampleWave, type WaveLoad } from "./useSampleWave";
import { getSample } from "../engine/client";

vi.mock("./useSampleWave", () => ({ useSampleWave: vi.fn() }));
// The imported sample's file is in the library (so it is not missing); the engine just has not loaded it.
vi.mock("../engine/libraryApi", async (orig) => ({
  ...(await orig<typeof import("../engine/libraryApi")>()),
  useLibrary: () => ({ samples: [{ id: "user:abc", name: "abc", file_name: "abc.wav", bytes: 1, facts: null }], selected: null, loaded: true }),
}));
vi.mock("../engine/client", () => ({ getSample: vi.fn(), getEngine: vi.fn(() => null), onEngineState: vi.fn(() => () => {}) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function show(load: WaveLoad, facts: unknown) {
  vi.mocked(useSampleWave).mockReturnValue(load);
  vi.mocked(getSample).mockReturnValue(facts as ReturnType<typeof getSample>);
  const track = sampleTrack("k", "no_such", {});
  render(<SamplePanel track={track} project={project([track], [])} dispatch={vi.fn()} />);
}

const peak = () => ({ min: new Float32Array([-0.1, -0.2]), max: new Float32Array([0.1, 0.2]) });

describe("SamplePanel: the waveform's state", () => {
  it("while the sample loads, says so", () => {
    show({ kind: "loading" }, undefined);
    expect(screen.getByText("Loading the waveform…")).toBeTruthy();
  });

  it("a loaded sample the engine does not know says the track is silent", () => {
    show({ kind: "ready", wave: { duration: 1, channels: 1, peaks: [] } }, undefined);
    expect(screen.getByText(/no_such is not in the engine's samples. The track is silent./)).toBeTruthy();
  });

  it("an imported sample the engine has not loaded yet shows its waveform, both channels of a stereo one", () => {
    vi.mocked(useSampleWave).mockReturnValue({ kind: "ready", wave: { duration: 2, channels: 2, peaks: [peak(), peak()] } });
    vi.mocked(getSample).mockReturnValue(undefined);
    const track = sampleTrack("k", "user:abc", {});
    const { container } = render(<SamplePanel track={track} project={project([track], [])} dispatch={vi.fn()} />);
    expect(document.body.textContent).not.toMatch(/not in the engine's samples|silent/);
    expect(container.querySelectorAll("path.sx-wave-peak")).toHaveLength(2);
  });

  it("a read failure shows its message and not the silent claim", () => {
    show({ kind: "error", message: "loading took more than 10 s" }, undefined);
    expect(screen.getByText(/loading took more than 10 s/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/silent/);
  });

  it("a word in a box has no unit: Sustain on auto reads 'auto' with no 'beats'; a number keeps its unit", () => {
    show({ kind: "loading" }, undefined);
    const unitOf = (label: string) => screen.getByLabelText(label).closest("label")!.querySelector(".sx-inspector-unit")!.textContent;
    expect(unitOf("Sustain")).toBe("");
    expect(unitOf("Attack")).toBe("beats");
  });

  it("the unit follows what is typed, before it is committed: a word typed in Attack drops 'beats' at once", () => {
    show({ kind: "loading" }, undefined);
    const box = screen.getByLabelText("Attack");
    const unit = () => box.closest("label")!.querySelector(".sx-inspector-unit")!.textContent;
    expect(unit()).toBe("beats");
    fireEvent.change(box, { target: { value: "auto" } });
    expect(unit()).toBe("");
  });
});
