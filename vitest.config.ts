import { defineConfig } from "vitest/config";

// Unit tests run in plain Node: no webview, no scsynth. Tauri's JS API is mocked in src/test/setup.ts.
// Component tests (*.test.tsx) opt into a DOM with `// @vitest-environment jsdom` at the top of the file.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
  },
});
