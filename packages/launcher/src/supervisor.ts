// Child process supervision: start, restart with capped exponential backoff, stop.
//
// The restart contract (packages/agent/README.md, docs/API.md):
//   agent  exit 0           done (the game is finished, or it was stopped): not restarted
//          exit 2           configuration / authentication error: not restarted, reported
//          exit 1, signal   restarted on the same database, with backoff; after more than
//                           `maxRestarts` restarts within a minute it is left down, loudly
//                           (the server's deadlines still play its moves: a pass, a $0 bid)
//   server exit 2           usage error: not restarted (the launcher gives up)
//          anything else    restarted on the same database and port, with backoff, forever
//
// Spawning and time are injected so the policy is unit-tested without processes.

export type ChildKind = "server" | "agent";

export interface ChildSpec {
  name: string;
  kind: ChildKind;
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  logPath: string;
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
}

export interface ChildHandle {
  readonly pid: number | undefined;
  kill(signal: NodeJS.Signals): void;
  /** Resolves once, when the process has exited (or could not be started). */
  readonly exited: Promise<ExitInfo>;
}

export type SpawnFn = (spec: ChildSpec, attempt: number) => ChildHandle;

export interface Clock {
  now(): number;
  /** Returns a cancel function. */
  setTimeout(fn: () => void, ms: number): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export interface RestartPolicy {
  initialDelayMs: number;
  maxDelayMs: number;
  /** A run at least this long resets the backoff. */
  stableMs: number;
  windowMs: number;
  /** Agents: restarts allowed within `windowMs`; one more and the agent is left down. */
  maxRestarts: number;
}

export const DEFAULT_POLICY: RestartPolicy = {
  initialDelayMs: 250,
  maxDelayMs: 5_000,
  stableMs: 10_000,
  windowMs: 60_000,
  maxRestarts: 10,
};

/** The delay before the n-th consecutive restart (n >= 1). */
export function backoffMs(policy: RestartPolicy, n: number): number {
  return Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** Math.max(0, n - 1));
}

export type ChildStatus =
  | "running"
  | "waiting" // backing off before a restart
  | "done" // exited 0
  | "failed" // exited 2: not restarted
  | "gave-up" // crash loop: not restarted
  | "stopped"; // stopped by the launcher

export type SupervisorEvent =
  | { type: "spawn"; name: string; kind: ChildKind; pid: number | undefined; start: number }
  | {
      type: "exit";
      name: string;
      kind: ChildKind;
      code: number | null;
      signal: string | null;
      status: ChildStatus;
      /** When status is "waiting": the delay before the restart. */
      restartInMs?: number;
    };

interface Child {
  spec: ChildSpec;
  status: ChildStatus;
  handle: ChildHandle | null;
  starts: number;
  consecutive: number;
  startedAt: number;
  restartTimes: number[];
  cancelRestart: (() => void) | null;
}

export class Supervisor {
  private readonly children = new Map<string, Child>();
  private stopping = false;

  constructor(
    private readonly spawn: SpawnFn,
    private readonly clock: Clock = systemClock,
    private readonly policy: RestartPolicy = DEFAULT_POLICY,
    private readonly onEvent: (event: SupervisorEvent) => void = () => {},
    /**
     * Asked when an agent exits 0 while the launcher is not stopping: an agent also exits 0 when
     * someone else SIGTERMs it, so it is done only if the game is over. Resolve false when unsure
     * (e.g. the server is unreachable): the agent is restarted with the usual backoff, and a
     * restarted agent of a finished game just exits 0 again.
     */
    private readonly gameOver: () => Promise<boolean> = async () => true,
  ) {}

  /** Starts a child and supervises it from now on. */
  add(spec: ChildSpec): void {
    if (this.stopping) throw new Error("the supervisor is stopping");
    if (this.children.has(spec.name)) throw new Error(`child ${spec.name} already exists`);
    const child: Child = {
      spec,
      status: "running",
      handle: null,
      starts: 0,
      consecutive: 0,
      startedAt: 0,
      restartTimes: [],
      cancelRestart: null,
    };
    this.children.set(spec.name, child);
    this.start(child);
  }

  status(name: string): ChildStatus | undefined {
    return this.children.get(name)?.status;
  }

  /** How many times the child has been started (1 = never restarted). */
  starts(name: string): number {
    return this.children.get(name)?.starts ?? 0;
  }

  /** The pids of the running children, by name. */
  pids(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, c] of this.children) {
      if (c.status === "running" && c.handle?.pid !== undefined) out[name] = c.handle.pid;
    }
    return out;
  }

  get isStopping(): boolean {
    return this.stopping;
  }

  private start(child: Child): void {
    child.cancelRestart = null;
    child.starts += 1;
    child.status = "running";
    child.startedAt = this.clock.now();
    const handle = this.spawn(child.spec, child.starts);
    child.handle = handle;
    this.onEvent({
      type: "spawn",
      name: child.spec.name,
      kind: child.spec.kind,
      pid: handle.pid,
      start: child.starts,
    });
    void handle.exited.then((info) => this.exited(child, handle, info));
  }

  private exited(child: Child, handle: ChildHandle, info: ExitInfo): void {
    if (child.handle !== handle) return;
    child.handle = null;
    const report = (status: ChildStatus, restartInMs?: number): void => {
      child.status = status;
      this.onEvent({
        type: "exit",
        name: child.spec.name,
        kind: child.spec.kind,
        code: info.code,
        signal: info.signal,
        status,
        ...(restartInMs === undefined ? {} : { restartInMs }),
      });
    };
    if (this.stopping) {
      report("stopped");
      return;
    }
    if (info.code === 2) {
      report("failed");
      return;
    }
    if (info.code === 0 && child.spec.kind === "agent") {
      child.status = "waiting";
      void this.gameOver()
        .catch(() => false)
        .then((over) => {
          if (this.stopping) report("stopped");
          else if (over) report("done");
          else this.restartLater(child, report);
        });
      return;
    }
    this.restartLater(child, report);
  }

  private restartLater(
    child: Child,
    report: (status: ChildStatus, restartInMs?: number) => void,
  ): void {
    const now = this.clock.now();
    if (now - child.startedAt >= this.policy.stableMs) child.consecutive = 0;
    child.consecutive += 1;
    child.restartTimes = child.restartTimes.filter((t) => now - t < this.policy.windowMs);
    if (child.spec.kind === "agent" && child.restartTimes.length >= this.policy.maxRestarts) {
      report("gave-up");
      return;
    }
    child.restartTimes.push(now);
    const delay = backoffMs(this.policy, child.consecutive);
    report("waiting", delay);
    child.cancelRestart = this.clock.setTimeout(() => {
      if (!this.stopping && child.status === "waiting") this.start(child);
    }, delay);
  }

  /**
   * Stops every child: SIGTERM, then SIGKILL for those still running after `graceMs`. Pending
   * restarts are cancelled. Resolves when every child has exited.
   */
  async stop(graceMs = 5_000): Promise<void> {
    this.stopping = true;
    const waits: Promise<unknown>[] = [];
    for (const child of this.children.values()) {
      child.cancelRestart?.();
      child.cancelRestart = null;
      if (child.status === "waiting") child.status = "stopped";
      const handle = child.handle;
      if (!handle) continue;
      handle.kill("SIGTERM");
      waits.push(handle.exited);
    }
    if (waits.length === 0) return;
    const all = Promise.all(waits);
    let cancel = (): void => {};
    const timedOut = await Promise.race([
      all.then(() => false),
      new Promise<boolean>((resolve) => {
        cancel = this.clock.setTimeout(() => resolve(true), graceMs);
      }),
    ]);
    cancel();
    if (timedOut) {
      for (const child of this.children.values()) child.handle?.kill("SIGKILL");
      await all;
    }
  }

  /** Immediately SIGKILLs every running child (a second Ctrl-C). */
  killAll(): void {
    this.stopping = true;
    for (const child of this.children.values()) {
      child.cancelRestart?.();
      child.handle?.kill("SIGKILL");
    }
  }
}
