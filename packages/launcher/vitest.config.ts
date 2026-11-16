import { defineConfig } from "vitest/config";

// Unit tests: no processes, no network. The full-stack tests (e2e/) have their own config.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 },
});
