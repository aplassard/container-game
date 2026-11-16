import { afterAll } from "vitest";
import { removeTempDirs } from "./helpers.js";

// Agent processes and harnesses are closed by each test's own cleanup before this runs.
afterAll(() => removeTempDirs());
