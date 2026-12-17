import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests: no processes, no network. The full-stack tests (e2e/) have their own config.
export default defineConfig({
  resolve: {
    alias: {
      "@container/bots": fileURLToPath(new URL("../bots/src/index.ts", import.meta.url)),
      "@container/engine": fileURLToPath(new URL("../engine/src/index.ts", import.meta.url)),
    },
  },
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 },
});
