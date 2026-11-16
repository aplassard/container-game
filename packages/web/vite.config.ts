/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The engine is consumed from source so that typecheck, dev and build never depend on a prior
// engine build; it is plain ESM TypeScript with no Node-only imports.
const engineSource = fileURLToPath(new URL("../engine/src/index.ts", import.meta.url));

export default defineConfig({
  // Absolute asset URLs: deep links under the server's SPA fallback must still find /assets.
  base: "/",
  resolve: { alias: { "@container/engine": engineSource } },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 600 },
  server: { port: 5173, strictPort: false },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 30_000,
  },
});
