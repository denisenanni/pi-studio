// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SynthPanel } from "./SynthPanel";
import { synthTrack } from "../test/builders";

afterEach(cleanup);

describe("instrument panel: code regions", () => {
  it("a track with code regions says their code sets the synth parameters", () => {
    render(<SynthPanel track={synthTrack("lead")} dispatch={vi.fn()} codeRegions />);
    expect(screen.getByText(/code of this track's code regions sets their synth parameters/)).toBeTruthy();
  });

  it("a track without code regions shows no such note", () => {
    render(<SynthPanel track={synthTrack("lead")} dispatch={vi.fn()} />);
    expect(screen.queryByText(/sets their synth parameters/)).toBeNull();
  });
});
