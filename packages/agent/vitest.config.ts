import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@container/bots": fileURLToPath(new URL("../bots/src/index.ts", import.meta.url)),
      "@container/engine": fileURLToPath(new URL("../engine/src/index.ts", import.meta.url)),
    },
  },
  test: {
    testTimeout: 30_000,
    setupFiles: ["test/setup.ts"],
  },
});
