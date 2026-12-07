import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The agent and the engine from source, so the tests need no build. No network: the games here
// are played by the scripted model and the scripted seats only.
const src = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: "@container/agent/testing", replacement: src("../agent/src/testing/index.ts") },
      { find: "@container/agent", replacement: src("../agent/src/index.ts") },
      { find: "@container/engine", replacement: src("../engine/src/index.ts") },
    ],
  },
  test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 },
});
