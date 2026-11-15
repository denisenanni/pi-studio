import { defineConfig } from "vitest/config";

// Unit tests run in plain Node: no webview, no scsynth. Tauri's JS API is mocked in src/test/setup.ts.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/test/setup.ts"],
  },
});
