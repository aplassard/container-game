import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Full-stack tests: the built launcher, server, agents and web UI as real processes (run
// `npm run build` first). The test-side helpers use the packages' sources.
const src = (pkg: string): string =>
  fileURLToPath(new URL(`../${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@container/engine": src("engine"),
      "@container/server": src("server"),
      "@container/agent": src("agent"),
    },
  },
  test: {
    include: ["e2e/**/*.test.ts"],
    setupFiles: ["e2e/setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: true,
  },
});
