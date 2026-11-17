import { defineConfig, devices } from "@playwright/test";

// The owner's criterion 1 as a test: the real launcher (server + agent processes) and a real
// browser playing seat 0 through the UI to the final scoring ceremony. Needs `npm run build`.
// Locally a preinstalled Chromium can be used with PW_CHROMIUM_EXECUTABLE.
const executablePath = process.env.PW_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: "e2e-browser",
  timeout: 240_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    trace: "off",
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    launchOptions: executablePath ? { executablePath } : {},
  },
});
