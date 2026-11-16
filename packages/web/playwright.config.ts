import { defineConfig, devices } from "@playwright/test";

// e2e runs against the production build in demo mode (the in-page engine and bots), so it needs
// no game server. Locally a preinstalled Chromium can be used with PW_CHROMIUM_EXECUTABLE.
const executablePath = process.env.PW_CHROMIUM_EXECUTABLE;
const port = Number(process.env.E2E_PORT ?? 4319);

export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    trace: "off",
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: {
    command: `npm run build && npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/`,
    // Never reuse a server: another checkout's preview on the same port would be tested silently.
    // With --strictPort a busy port fails loudly; pick another with E2E_PORT.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
