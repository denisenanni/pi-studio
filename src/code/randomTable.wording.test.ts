// The "Random functions need Sonic Pi" wording is set in the backend and matched in the UI: they must be the same text.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RANDOM_NEEDS_SONIC_PI } from "./randomTable";

describe("the missing-table wording", () => {
  it("the backend's message is the UI's message, word for word", () => {
    const rust = readFileSync(new URL("../../src-tauri/src/engine/rand_table.rs", import.meta.url), "utf8");
    const m = rust.match(/pub const MISSING_MESSAGE: &str = "([^"]+)";/);
    expect(m?.[1]).toBe(RANDOM_NEEDS_SONIC_PI);
  });
});
