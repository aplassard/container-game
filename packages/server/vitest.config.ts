import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests run against the engine's source (as the typecheck does), so they need no engine build and
// share one engine module instance with the engine's test driver.
export default defineConfig({
  test: { testTimeout: 30_000 },
  resolve: {
    alias: {
      "@container/engine": fileURLToPath(new URL("../engine/src/index.ts", import.meta.url)),
    },
  },
});
