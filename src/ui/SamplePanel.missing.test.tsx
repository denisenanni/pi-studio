// @vitest-environment jsdom
// A sample the song uses that the library does not hold: the panel says which file is missing and offers to locate it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplePanel } from "./SamplePanel";
import { project, sampleTrack } from "../test/builders";
import type { LibrarySample } from "../engine/libraryApi";

let libraryNow: LibrarySample[] = [];
let libraryRead = true;
vi.mock("../engine/libraryApi", async (orig) => ({
  ...(await orig<typeof import("../engine/libraryApi")>()),
  useLibrary: () => ({ samples: libraryNow, selected: null, loaded: libraryRead }),
}));
vi.mock("./useSampleWave", () => ({ useSampleWave: () => ({ kind: "loading" }) }));
vi.mock("../engine/client", () => ({ getSample: vi.fn(() => undefined), getEngine: vi.fn(() => null), onEngineState: vi.fn(() => () => {}) }));

afterEach(() => { cleanup(); libraryNow = []; libraryRead = true; });

const OLD = "user:old";

function panel(onLocate?: () => void) {
  const track = sampleTrack("k", OLD);
  const p = { ...project([track], []), sampleMeta: { [OLD]: { name: "Kick one", fileName: "Kick one.wav" } } };
  render(<SamplePanel track={track} project={p} dispatch={vi.fn()} onLocate={onLocate} />);
}

describe("SamplePanel: a missing sample", () => {
  it("says which file is missing, and that the track is silent until it is located", () => {
    panel(() => {});
    expect(screen.getByText(/"Kick one\.wav" is missing/)).toBeTruthy();
    expect(screen.getByText(/silent/)).toBeTruthy();
    expect(screen.queryByText(/Waveform unavailable/)).toBeNull();
  });

  it("Locate file… calls back to pick a file", () => {
    const onLocate = vi.fn();
    panel(onLocate);
    fireEvent.click(screen.getByRole("button", { name: "Locate file…" }));
    expect(onLocate).toHaveBeenCalledTimes(1);
  });

  it("before the library has been read at all, nothing is missing yet (no false notice at startup)", () => {
    libraryRead = false;
    panel(() => {});
    expect(screen.queryByText(/is missing/)).toBeNull();
  });

  it("a sample the library holds is not missing: no notice", () => {
    libraryNow = [{ id: OLD, name: "Kick one", file_name: "Kick one.wav", bytes: 1, facts: null }];
    panel(() => {});
    expect(screen.queryByText(/is missing/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Locate file…" })).toBeNull();
  });
});
