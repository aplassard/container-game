// Failure handling: a failing deadline timeout is retried with backoff until it succeeds (liveness
// without a restart), repeated failures or a failed COMMIT make the instance broken (the process
// exits and a restart replays the file), creation is atomic at the file level, and the edge cases
// of the timer (no deadline, a clock that fires early).

import { existsSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Clock, ManualClock, type Timer } from "../src/clock.js";
import {
  type ApplyStage,
  GameServer,
  MAX_TIMEOUT_FAILURES,
  resolutionLogOf,
} from "../src/game-server.js";
import { AGENT_MS, assert, createServer, ownDecision, setup, tempDb } from "./helpers.js";

describe("a failing deadline timeout is retried", () => {
  const stages: ApplyStage[] = ["decision", "resolution", "events", "opened", "beforeCommit"];
  for (const stage of stages) {
    it(`a transient failure at "${stage}" clears and the decision then times out, without a restart`, () => {
      let failuresLeft = 3;
      const broken: string[] = [];
      const { server, clock } = createServer(setup(), {
        faults: {
          apply: (s) => {
            if (s === stage && failuresLeft > 0) {
              failuresLeft -= 1;
              throw new Error("transient");
            }
          },
        },
        onBroken: (reason) => broken.push(reason),
      });
      const d = ownDecision(server, 0);
      assert(d, "seat 0 opens the game");
      clock.advance(AGENT_MS); // attempt 1 fails
      expect(resolutionLogOf(server)).toEqual([]);
      clock.advance(1000); // attempt 2 (after 1 s) fails
      clock.advance(2000); // attempt 3 (after 2 s) fails
      expect(resolutionLogOf(server)).toEqual([]);
      expect(failuresLeft).toBe(0);
      clock.advance(3999);
      expect(resolutionLogOf(server)).toEqual([]);
      clock.advance(1); // attempt 4 (after 4 s) succeeds
      expect(resolutionLogOf(server)).toMatchObject([{ decisionId: d.id, by: "timeout" }]);
      expect(server.isOpen).toBe(true);
      expect(broken).toEqual([]);
      // The next decision's timer works as usual.
      clock.advance(AGENT_MS);
      expect(resolutionLogOf(server).length).toBe(2);
      server.close();
    });
  }

  it("the backoff is capped at 60 s, and after repeated failures the instance is broken", () => {
    const broken: string[] = [];
    const { server, clock, path } = createServer(setup(), {
      faults: {
        apply: () => {
          throw new Error("permanent");
        },
      },
      onBroken: (reason) => broken.push(reason),
    });
    clock.advance(AGENT_MS);
    const times: number[] = [];
    while (server.isOpen && times.length < 20) {
      const next = clock.nextAt();
      assert(next !== null, "a retry is armed while not broken");
      times.push(next - clock.now());
      clock.advanceTo(next);
    }
    expect(times.slice(0, MAX_TIMEOUT_FAILURES - 1)).toEqual([
      1000, 2000, 4000, 8000, 16000, 32000, 60000,
    ]);
    expect(server.isOpen).toBe(false);
    expect(broken).toEqual(["a deadline timeout keeps failing"]);
    expect(clock.pending()).toBe(0);
    server.close();
    // A restart (without the fault) recovers: the overdue decision times out at boot.
    const reopened = GameServer.open(path, { clock });
    expect(resolutionLogOf(reopened)).toMatchObject([{ by: "timeout" }]);
    reopened.close();
  });
});

describe("COMMIT failures", () => {
  it("a failed COMMIT breaks the instance; a reopen recovers and the client's retry applies once", () => {
    let fail = false;
    const broken: string[] = [];
    const { server, clock, path } = createServer(setup(), {
      faults: {
        apply: (s) => {
          if (fail && s === "commit") throw new Error("disk I/O error");
        },
      },
      onBroken: (reason) => broken.push(reason),
    });
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    fail = true;
    expect(() => server.submit(0, d.id, { kind: "endTurn" })).toThrow(/COMMIT/);
    expect(server.isOpen).toBe(false);
    expect(broken).toEqual(["COMMIT failed"]);
    expect(() => server.stateFor(0)).toThrow(/reopened/);
    server.close();
    const reopened = GameServer.open(path, { clock });
    expect(reopened.submit(0, d.id, { kind: "endTurn" }).status).toBe("accepted");
    expect(reopened.submit(0, d.id, { kind: "endTurn" }).status).toBe("already_resolved");
    expect(resolutionLogOf(reopened).length).toBe(1);
    reopened.close();
  });

  it("a failure after COMMIT tells onBroken too", () => {
    const broken: string[] = [];
    const { server } = createServer(setup(), {
      faults: {
        apply: (s) => {
          if (s === "afterCommit") throw new Error("crash");
        },
      },
      onBroken: (reason) => broken.push(reason),
    });
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    expect(() => server.submit(0, d.id, { kind: "endTurn" })).toThrow(/crash/);
    expect(broken).toEqual(["failure after COMMIT"]);
    server.close();
  });

  it("a broken instance ends waits at once", async () => {
    let fail = false;
    const { server } = createServer(setup(), {
      faults: {
        apply: (s) => {
          if (fail && s === "commit") throw new Error("disk I/O error");
        },
      },
    });
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    const waiting = server.waitForEvents(1, 0, 60_000);
    fail = true;
    expect(() => server.submit(0, d.id, { kind: "endTurn" })).toThrow();
    expect((await waiting).events).toEqual([]);
    server.close();
  });
});

describe("creation is atomic at the file level", () => {
  it("a crash before the creating COMMIT leaves no file; a later create succeeds", () => {
    const path = tempDb();
    expect(() =>
      GameServer.create(path, setup(), {
        clock: new ManualClock(),
        faults: {
          create: () => {
            throw new Error("crash during create");
          },
        },
      }),
    ).toThrow(/crash/);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.creating`)).toBe(false);
    const server = GameServer.create(path, setup(), { clock: new ManualClock() });
    expect(server.stateFor(0).decisions.length).toBe(1);
    server.close();
    expect(existsSync(`${path}.creating`)).toBe(false);
  });

  it("a stale temporary file from a crashed create is replaced", () => {
    const path = tempDb();
    writeFileSync(`${path}.creating`, "garbage from a crash");
    writeFileSync(`${path}.creating-wal`, "garbage");
    const server = GameServer.create(path, setup(), { clock: new ManualClock() });
    server.close();
    GameServer.open(path, { clock: new ManualClock() }).close();
  });
});

describe("timer edge cases", () => {
  it("timeout() on a decision without a deadline does nothing", () => {
    const { server, clock } = createServer(setup({ kinds: ["human", "agent", "agent"] }));
    const d = ownDecision(server, 0);
    assert(d && d.deadline === null, "the human has no deadline");
    clock.advance(10 * AGENT_MS);
    expect(server.timeout(d.id)).toBe(false);
    expect(resolutionLogOf(server)).toEqual([]);
    server.close();
  });

  it("a timer that fires early (the clock went back) re-arms instead of resolving", () => {
    // A clock whose timers the test fires by hand, at any time.
    let now = 1_000_000;
    const pending: { at: number; fn: () => void; live: boolean }[] = [];
    const clock: Clock = {
      now: () => now,
      schedule: (at, fn): Timer => {
        const t = { at, fn, live: true };
        pending.push(t);
        return {
          cancel: () => {
            t.live = false;
          },
        };
      },
    };
    const server = GameServer.create(tempDb(), setup(), { clock });
    const first = pending.find((t) => t.live);
    assert(first, "the first deadline is armed");
    expect(first.at).toBe(now + AGENT_MS);
    now = first.at - 5000; // the timer fires 5 s early
    first.live = false;
    first.fn();
    expect(resolutionLogOf(server)).toEqual([]);
    const rearmed = pending.filter((t) => t.live);
    expect(rearmed.map((t) => t.at)).toEqual([first.at]);
    now = first.at;
    rearmed[0]?.fn();
    expect(resolutionLogOf(server)).toMatchObject([{ by: "timeout" }]);
    server.close();
  });

  it("eventsFor refuses a negative or fractional after", () => {
    const { server } = createServer();
    for (const bad of [-1, 1.5, Number.NaN, 2 ** 60]) {
      expect(() => server.eventsFor(0, bad)).toThrow(RangeError);
    }
    expect(server.eventsFor(0, 0).events).toEqual([]);
    server.close();
  });
});
