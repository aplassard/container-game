import { describe, expect, it } from "vitest";
import { ManualClock, SystemClock } from "../src/clock.js";

describe("ManualClock", () => {
  it("fires due timers in time order, each at its own time, including ones scheduled meanwhile", () => {
    const clock = new ManualClock(1000);
    const fired: [string, number][] = [];
    clock.schedule(1300, () => fired.push(["c", clock.now()]));
    clock.schedule(1100, () => {
      fired.push(["a", clock.now()]);
      clock.schedule(1200, () => fired.push(["b", clock.now()]));
    });
    const cancelled = clock.schedule(1150, () => fired.push(["x", clock.now()]));
    cancelled.cancel();
    clock.schedule(5000, () => fired.push(["late", clock.now()]));
    clock.advance(400);
    expect(fired).toEqual([
      ["a", 1100],
      ["b", 1200],
      ["c", 1300],
    ]);
    expect(clock.now()).toBe(1400);
    expect(clock.nextAt()).toBe(5000);
    expect(clock.pending()).toBe(1);
    clock.schedule(1000, () => fired.push(["past", clock.now()]));
    clock.runDue();
    expect(fired.at(-1)).toEqual(["past", 1400]);
  });
});

describe("SystemClock", () => {
  it("fires at or after the time, never before, and can be cancelled", async () => {
    const clock = new SystemClock();
    const at = clock.now() + 30;
    const firedAt = await new Promise<number>((done) => clock.schedule(at, () => done(Date.now())));
    expect(firedAt).toBeGreaterThanOrEqual(at);
    let fired = false;
    clock
      .schedule(clock.now() + 5, () => {
        fired = true;
      })
      .cancel();
    await new Promise((r) => setTimeout(r, 30));
    expect(fired).toBe(false);
  });
});
