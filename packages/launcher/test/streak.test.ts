import { expect, it } from "vitest";
import { FailureStreak } from "../src/streak.js";

it("reports each failure for a minute, announces once, then stays quiet", () => {
  const s = new FailureStreak(60_000, 10_000);
  let t = 0;
  expect(s.started(t)).toBe(true);
  const verdicts: string[] = [];
  for (let i = 0; i < 30; i++) {
    t += 1_000;
    verdicts.push(s.failed(t));
    t += 4_000; // backoff
    expect(s.started(t)).toBe(verdicts.at(-1) === "report");
  }
  expect(verdicts.filter((v) => v === "announce")).toHaveLength(1);
  const first = verdicts.indexOf("announce");
  expect(verdicts.slice(0, first).every((v) => v === "report")).toBe(true);
  expect(verdicts.slice(first + 1).every((v) => v === "quiet")).toBe(true);
  // 1 s run + 4 s backoff: the minute is reached on the 13th failure (t = 61 s).
  expect(first).toBe(12);
  // A run that lasts again resets the streak.
  s.started(t);
  t += 10_000;
  expect(s.failed(t)).toBe("report");
});
