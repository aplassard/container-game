// Drives a GameClient: loads the snapshot and the history, long-polls the event stream, reloads
// the snapshot after new events, reconnects with backoff, and resyncs when the stream goes
// backwards. React reads it through `useSyncExternalStore`.

import type { Choice } from "@container/engine";
import { AuthError, type GameClient, type SubmitResult } from "../client/api.js";
import { type Action, initialState, reduce, type UIState } from "./reducer.js";

export interface SessionOptions {
  /** Long-poll wait per request. */
  waitMs?: number;
  /** First reconnect delay; doubles up to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export class GameSession {
  readonly client: GameClient;
  private state: UIState = initialState;
  private readonly listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private readonly waitMs: number;
  private readonly backoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(client: GameClient, options: SessionOptions = {}) {
    this.client = client;
    this.waitMs = options.waitMs ?? 25_000;
    this.backoffMs = options.backoffMs ?? 500;
    this.maxBackoffMs = options.maxBackoffMs ?? 8_000;
    this.sleep = options.sleep ?? defaultSleep;
  }

  getState = (): UIState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  dispatch(action: Action): void {
    const next = reduce(this.state, action);
    if (next === this.state) return;
    this.state = next;
    for (const l of this.listeners) l();
  }

  start(): void {
    if (this.controller) return;
    this.controller = new AbortController();
    void this.run(this.controller.signal);
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
  }

  private async load(signal: AbortSignal): Promise<void> {
    const snapshot = await this.client.getState(signal);
    this.dispatch({ type: "snapshot", snapshot });
    // The history up to now, so the log starts complete (no waiting).
    for (let pages = 0; pages < 10_000; pages++) {
      const after = this.state.eventSeq;
      const page = await this.client.getEvents(after, 0, signal);
      this.dispatch({ type: "events", after, page, catchUp: true });
      if (!page.more) break;
    }
  }

  private async refresh(signal: AbortSignal): Promise<void> {
    const snapshot = await this.client.getState(signal);
    this.dispatch({ type: "snapshot", snapshot });
  }

  private async run(signal: AbortSignal): Promise<void> {
    let backoff = this.backoffMs;
    let loaded = false;
    let refreshNext = false;
    let more = false;
    while (!signal.aborted) {
      try {
        if (!loaded || this.state.resync) {
          if (this.state.resync) this.dispatch({ type: "reset" });
          await this.load(signal);
          loaded = true;
          this.dispatch({ type: "status", status: "live" });
          backoff = this.backoffMs;
          continue;
        }
        if ((this.state.stale && !more) || refreshNext) {
          await this.refresh(signal);
          refreshNext = false;
          if (this.state.status !== "live") this.dispatch({ type: "status", status: "live" });
          continue;
        }
        const after = this.state.eventSeq;
        const page = await this.client.getEvents(after, more ? 0 : this.waitMs, signal);
        if (signal.aborted) return;
        // A backlog served page by page (after an outage) is history, not something to animate.
        const catchUp = more || page.more;
        more = page.more;
        this.dispatch({ type: "events", after, page, catchUp });
        if (this.state.status !== "live") this.dispatch({ type: "status", status: "live" });
        backoff = this.backoffMs;
      } catch (error) {
        if (signal.aborted || isAbort(error)) return;
        if (error instanceof AuthError) {
          this.dispatch({ type: "status", status: "auth", error: error.message });
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.dispatch({
          type: "status",
          status: loaded ? "reconnecting" : "connecting",
          error: message,
        });
        await this.sleep(backoff, signal);
        backoff = Math.min(this.maxBackoffMs, backoff * 2);
        // After an outage, take a fresh snapshot first: the server may have restarted.
        refreshNext = loaded;
      }
    }
  }

  async submit(decisionId: number, choice: Choice): Promise<SubmitResult> {
    const result = await this.client.submit(decisionId, choice);
    if (result.status === "auth") {
      this.stop();
      this.dispatch({ type: "status", status: "auth", error: "unauthorized" });
      return result;
    }
    if (
      result.status === "already_resolved" ||
      result.status === "not_owner" ||
      (result.status === "error" && result.unconfirmed)
    ) {
      // The decision is gone (resolved by a deadline, or never ours): show the current state.
      const signal = this.controller?.signal ?? new AbortController().signal;
      try {
        await this.refresh(signal);
      } catch {
        // The event loop will catch up.
      }
    }
    return result;
  }
}
