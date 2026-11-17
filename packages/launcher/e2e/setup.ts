import { afterEach } from "vitest";
import { settleTemps } from "./harness.js";

// Keep a failing test's game directory and logs (CI uploads them); remove a passing test's.
afterEach(({ task }) => settleTemps(task.result?.state === "fail"));
