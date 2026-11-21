// Time for the server: the current time and one-shot timers at an absolute time. Deadlines are
// absolute (epoch milliseconds, persisted in the decision table), so a timer is armed "at" a time,
// not "after" a delay; that is what makes re-arming on boot exact (specs/README.md obligation 5).
//
// `SystemClock` is the real one. `ManualClock` is a deterministic clock for tests: time moves only
// when the test advances it, and due timers fire in deadline order, synchronously.

export interface Timer {
  cancel(): void;
}

export interface Clock {
  /** Epoch milliseconds. */
  now(): number;
  /** Calls `callback` once, at or after `at` (epoch milliseconds); at once if `at` has passed. */
  schedule(at: number, callback: () => void): Timer;
}

/** setTimeout's largest delay; longer waits re-arm. */
const MAX_DELAY_MS = 2_147_483_647;

/** The real clock. Its timers do not keep the process alive (the HTTP server does). */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }

  schedule(at: number, callback: () => void): Timer {
    let handle: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const arm = (): void => {
      const delay = Math.min(Math.max(0, at - Date.now()), MAX_DELAY_MS);
      handle = setTimeout(() => {
        if (cancelled) return;
        // setTimeout may fire a little early, and long waits are split: never fire before `at`.
        if (Date.now() < at) arm();
        else callback();
      }, delay);
      handle.unref();
    };
    arm();
    return {
      cancel: () => {
        cancelled = true;
        if (handle !== undefined) clearTimeout(handle);
      },
    };
  }
}

interface PendingTimer {
  at: number;
  order: number;
  callback: () => void;
}

/**
 * A clock that only moves when told to. `advance` / `advanceTo` fire every timer that falls due,
 * earliest first, each at its own time, including timers scheduled by the callbacks themselves.
 * Ties fire in the order they were scheduled, or in reverse with `ties: "reversed"`: the `Clock`
 * contract does not order them, so tests can check that nothing relies on it.
 */
export class ManualClock implements Clock {
  private time: number;
  private order = 0;
  private readonly timers = new Map<number, PendingTimer>();
  private readonly reversed: boolean;

  constructor(start = 1_700_000_000_000, options: { ties?: "scheduled" | "reversed" } = {}) {
    this.time = start;
    this.reversed = options.ties === "reversed";
  }

  now(): number {
    return this.time;
  }

  schedule(at: number, callback: () => void): Timer {
    const order = ++this.order;
    this.timers.set(order, { at, order, callback });
    return { cancel: () => this.timers.delete(order) };
  }

  /** The earliest pending timer's time, or null. */
  nextAt(): number | null {
    const next = this.earliest();
    return next ? next.at : null;
  }

  /** Number of pending timers. */
  pending(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    this.advanceTo(this.time + ms);
  }

  advanceTo(target: number): void {
    for (;;) {
      const next = this.earliest();
      if (!next || next.at > target) break;
      this.timers.delete(next.order);
      this.time = Math.max(this.time, next.at);
      next.callback();
    }
    this.time = Math.max(this.time, target);
  }

  /** Fires the timers already due, without moving time. */
  runDue(): void {
    this.advanceTo(this.time);
  }

  private earliest(): PendingTimer | undefined {
    let best: PendingTimer | undefined;
    for (const t of this.timers.values()) {
      const earlierTie = this.reversed
        ? t.order > (best?.order ?? 0)
        : t.order < (best?.order ?? 0);
      if (!best || t.at < best.at || (t.at === best.at && earlierTie)) best = t;
    }
    return best;
  }
}
