import { describe, expect, it } from "vitest";
import {
  backoffMs,
  type ChildHandle,
  type ChildSpec,
  type Clock,
  DEFAULT_POLICY,
  type ExitInfo,
  Supervisor,
  type SupervisorEvent,
} from "../src/supervisor.js";

class ManualClock implements Clock {
  t = 0;
  private timers: { at: number; fn: () => void; live: boolean }[] = [];
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): () => void {
    const timer = { at: this.t + ms, fn, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }
  pending(): number {
    return this.timers.filter((x) => x.live).length;
  }
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await flush();
    for (;;) {
      const next = this.timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.t = next.at;
      next.live = false;
      next.fn();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

class FakeChild implements ChildHandle {
  readonly signals: string[] = [];
  private resolveExit: (info: ExitInfo) => void = () => {};
  readonly exited = new Promise<ExitInfo>((r) => {
    this.resolveExit = r;
  });
  done = false;
  constructor(
    readonly pid: number,
    private readonly ignoreTerm = false,
  ) {}
  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    if (signal === "SIGTERM" && this.ignoreTerm) return;
    this.exit(signal === "SIGTERM" ? 0 : null, signal === "SIGTERM" ? null : signal);
  }
  exit(code: number | null, signal: string | null = null): void {
    if (this.done) return;
    this.done = true;
    this.resolveExit({ code, signal });
  }
}

function setup(
  policy = DEFAULT_POLICY,
  ignoreTerm = false,
  gameOver: () => Promise<boolean> = async () => true,
) {
  const clock = new ManualClock();
  const spawned: { spec: ChildSpec; child: FakeChild }[] = [];
  const events: SupervisorEvent[] = [];
  let pid = 100;
  const sup = new Supervisor(
    (spec) => {
      const child = new FakeChild(++pid, ignoreTerm);
      spawned.push({ spec, child });
      return child;
    },
    clock,
    policy,
    (e) => events.push(e),
    gameOver,
  );
  const last = (name: string): FakeChild => {
    const found = spawned.filter((s) => s.spec.name === name).at(-1);
    if (!found) throw new Error(`no ${name}`);
    return found.child;
  };
  const spec = (name: string, kind: "server" | "agent"): ChildSpec => ({
    name,
    kind,
    command: "node",
    args: [],
    env: {},
    logPath: `/dev/null`,
  });
  return { clock, spawned, events, sup, last, spec };
}

describe("backoff", () => {
  it("doubles from 250 ms and caps at 5 s", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffMs(DEFAULT_POLICY, n))).toEqual([
      250, 500, 1000, 2000, 4000, 5000, 5000, 5000,
    ]);
  });
});

describe("Supervisor", () => {
  it("does not restart an agent that exits 0 (done) or 2 (configuration error)", async () => {
    const t = setup();
    t.sup.add(t.spec("agent-1", "agent"));
    t.sup.add(t.spec("agent-2", "agent"));
    t.last("agent-1").exit(0);
    t.last("agent-2").exit(2);
    await t.clock.advance(60_000);
    expect(t.spawned).toHaveLength(2);
    expect(t.sup.status("agent-1")).toBe("done");
    expect(t.sup.status("agent-2")).toBe("failed");
    expect(t.sup.pids()).toEqual({});
  });

  it("restarts an agent that exits 0 (e.g. a stray SIGTERM) while the game is not over", async () => {
    let over = false;
    let asked = 0;
    const t = setup(DEFAULT_POLICY, false, async () => {
      asked += 1;
      if (asked === 2) throw new Error("server unreachable");
      return over;
    });
    t.sup.add(t.spec("agent-1", "agent"));
    t.last("agent-1").exit(0);
    await flush();
    expect(t.events.at(-1)).toMatchObject({ status: "waiting", restartInMs: 250, code: 0 });
    await t.clock.advance(250);
    expect(t.spawned).toHaveLength(2);
    // Unsure (the check fails): restarted too, with the next backoff.
    t.last("agent-1").exit(0);
    await flush();
    expect(t.events.at(-1)).toMatchObject({ status: "waiting", restartInMs: 500 });
    await t.clock.advance(500);
    expect(t.spawned).toHaveLength(3);
    // Once the game is over, exit 0 is done: no loop.
    over = true;
    t.last("agent-1").exit(0);
    await t.clock.advance(60_000);
    expect(t.sup.status("agent-1")).toBe("done");
    expect(t.spawned).toHaveLength(3);
    expect(asked).toBe(3);
  });

  it("an agent that keeps exiting 0 in an unfinished game is left down after maxRestarts", async () => {
    const t = setup({ ...DEFAULT_POLICY, maxRestarts: 2 }, false, async () => false);
    t.sup.add(t.spec("agent-1", "agent"));
    for (let i = 0; i < 3; i++) {
      t.last("agent-1").exit(0);
      await t.clock.advance(5_000);
    }
    expect(t.sup.status("agent-1")).toBe("gave-up");
    expect(t.spawned).toHaveLength(3);
  });

  it("restarts an agent after exit 1 or a signal, with capped exponential backoff", async () => {
    const t = setup();
    t.sup.add(t.spec("agent-1", "agent"));
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      t.last("agent-1").exit(i % 2 ? 1 : null, i % 2 ? null : "SIGKILL");
      await flush();
      const e = t.events.at(-1);
      expect(e).toMatchObject({ type: "exit", name: "agent-1", status: "waiting" });
      const delay = e?.type === "exit" ? (e.restartInMs ?? -1) : -1;
      delays.push(delay);
      expect(t.sup.status("agent-1")).toBe("waiting");
      await t.clock.advance(delay - 1);
      expect(t.spawned).toHaveLength(i + 1);
      await t.clock.advance(1);
      expect(t.spawned).toHaveLength(i + 2);
      expect(t.sup.status("agent-1")).toBe("running");
    }
    expect(delays).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);
    expect(t.sup.starts("agent-1")).toBe(8);
  });

  it("resets the backoff after a stable run", async () => {
    const t = setup();
    t.sup.add(t.spec("agent-1", "agent"));
    for (let i = 0; i < 3; i++) {
      t.last("agent-1").exit(1);
      await t.clock.advance(10_000);
    }
    await t.clock.advance(DEFAULT_POLICY.stableMs);
    t.last("agent-1").exit(1);
    await flush();
    expect(t.events.at(-1)).toMatchObject({ status: "waiting", restartInMs: 250 });
  });

  it("gives up on an agent that crashes more than maxRestarts times in a minute", async () => {
    const t = setup({ ...DEFAULT_POLICY, maxRestarts: 3 });
    t.sup.add(t.spec("agent-1", "agent"));
    for (let i = 0; i < 3; i++) {
      t.last("agent-1").exit(1);
      await t.clock.advance(5_000);
    }
    expect(t.spawned).toHaveLength(4);
    t.last("agent-1").exit(1);
    await t.clock.advance(60_000);
    expect(t.sup.status("agent-1")).toBe("gave-up");
    expect(t.spawned).toHaveLength(4);
  });

  it("restarts are counted per minute: slow crashes never give up", async () => {
    const t = setup({ ...DEFAULT_POLICY, maxRestarts: 2 });
    t.sup.add(t.spec("agent-1", "agent"));
    for (let i = 0; i < 10; i++) {
      t.last("agent-1").exit(1);
      await t.clock.advance(31_000);
      expect(t.sup.status("agent-1")).toBe("running");
    }
  });

  it("maxRestarts 0 leaves a crashed agent down at once", async () => {
    const t = setup({ ...DEFAULT_POLICY, maxRestarts: 0 });
    t.sup.add(t.spec("agent-1", "agent"));
    t.last("agent-1").exit(null, "SIGKILL");
    await t.clock.advance(10_000);
    expect(t.sup.status("agent-1")).toBe("gave-up");
    expect(t.spawned).toHaveLength(1);
  });

  it("restarts the server on any exit but 2, forever, even exit 0", async () => {
    const t = setup({ ...DEFAULT_POLICY, maxRestarts: 1 });
    t.sup.add(t.spec("server", "server"));
    for (let i = 0; i < 30; i++) {
      t.last("server").exit(
        i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : null,
        i % 3 === 2 ? "SIGKILL" : null,
      );
      await t.clock.advance(5_000);
      expect(t.sup.status("server")).toBe("running");
    }
    expect(t.spawned).toHaveLength(31);
    t.last("server").exit(2);
    await t.clock.advance(60_000);
    expect(t.sup.status("server")).toBe("failed");
  });

  it("stop() sends SIGTERM, cancels pending restarts, and reports 'stopped'", async () => {
    const t = setup();
    t.sup.add(t.spec("server", "server"));
    t.sup.add(t.spec("agent-1", "agent"));
    t.sup.add(t.spec("agent-2", "agent"));
    t.last("agent-2").exit(1);
    await flush();
    expect(t.sup.status("agent-2")).toBe("waiting");
    await t.sup.stop(1_000);
    expect(t.last("server").signals).toEqual(["SIGTERM"]);
    expect(t.last("agent-1").signals).toEqual(["SIGTERM"]);
    await t.clock.advance(60_000);
    expect(t.spawned).toHaveLength(3);
    for (const n of ["server", "agent-1", "agent-2"]) expect(t.sup.status(n)).toBe("stopped");
    expect(() => t.sup.add(t.spec("agent-3", "agent"))).toThrow(/stopping/);
  });

  it("stop() SIGKILLs a child that ignores SIGTERM after the grace period", async () => {
    const t = setup(DEFAULT_POLICY, true);
    t.sup.add(t.spec("server", "server"));
    let stopped = false;
    const p = t.sup.stop(2_000).then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    await t.clock.advance(1_999);
    expect(stopped).toBe(false);
    await t.clock.advance(1);
    await p;
    expect(t.last("server").signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("a restart already scheduled does not fire after stop()", async () => {
    const t = setup();
    t.sup.add(t.spec("server", "server"));
    t.last("server").exit(null, "SIGKILL");
    await flush();
    expect(t.clock.pending()).toBe(1);
    await t.sup.stop();
    await t.clock.advance(10_000);
    expect(t.spawned).toHaveLength(1);
  });

  it("killAll() SIGKILLs everything at once", async () => {
    const t = setup(DEFAULT_POLICY, true);
    t.sup.add(t.spec("server", "server"));
    t.sup.add(t.spec("agent-1", "agent"));
    t.sup.killAll();
    expect(t.last("server").signals).toEqual(["SIGKILL"]);
    expect(t.last("agent-1").signals).toEqual(["SIGKILL"]);
    await t.clock.advance(60_000);
    expect(t.spawned).toHaveLength(2);
  });

  it("reports spawns with their start count and the running pids", async () => {
    const t = setup();
    t.sup.add(t.spec("server", "server"));
    t.last("server").exit(1);
    await t.clock.advance(250);
    const spawns = t.events.filter((e) => e.type === "spawn");
    expect(spawns.map((e) => e.type === "spawn" && e.start)).toEqual([1, 2]);
    expect(t.sup.pids()).toEqual({ server: t.last("server").pid });
    expect(() => t.sup.add(t.spec("server", "server"))).toThrow(/already exists/);
  });
});
