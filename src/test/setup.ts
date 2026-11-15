// Global test setup: replace Tauri's JS API (there is no webview / Rust side in unit tests).
import { vi } from "vitest";
import { fakeInvoke } from "./tauri";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(fakeInvoke) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
