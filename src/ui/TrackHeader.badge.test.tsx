// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TrackHeader } from "./Tracks";
import { sampleTrack } from "../test/builders";

afterEach(() => cleanup());

function header(badge: { title: string } | null) {
  const track = sampleTrack("a", "user:old");
  render(<TrackHeader track={track} source="Kick one" selected={false} dimmed={false} dispatch={vi.fn()} onMenu={vi.fn()}
    renaming={false} onRename={vi.fn()} onStartRename={vi.fn()} armed={false} onArm={vi.fn()} badge={badge} />);
}

describe("TrackHeader's badge", () => {
  it("shows a badge whose tooltip names the file", () => {
    header({ title: "Kick one.wav is missing" });
    expect(screen.getByLabelText("Kick one.wav is missing")).toBeTruthy();
  });
  it("shows no badge when there is none", () => {
    header(null);
    expect(screen.queryByLabelText(/missing|could not load/)).toBeNull();
  });
});
