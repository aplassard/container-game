// The game server's HTTP API as the agent uses it (docs/API.md). Every shape the agent depends on
// is declared here, so adapting to a server change touches this module only. The agent only ever
// sends its own token.

import type { Choice, GameEvent, OwnDecision, PlayerView, Scores } from "@container/engine";

export type ServerDecision = OwnDecision & { deadline: string | null };

export interface StateResponse {
  gameId: string;
  you: number;
  seats: { seat: number; name: string; kind: "human" | "agent" }[];
  seq: number;
  phase: "playing" | "ending" | "finished";
  view: PlayerView;
  decisions: ServerDecision[];
  scores?: Scores;
  /**
   * Not part of the body: the server's clock from the response's `Date` header (ms epoch, second
   * resolution), and the local monotonic time (`performance.now()`) at which the response arrived.
   * Deadlines are server times, so time left is computed from these, never from the local wall
   * clock. Absent when the server sent no `Date` header.
   */
  clock?: { server: number; mono: number };
}

export type ServerEvent = GameEvent & { seq: number; at: string };

/** docs/API.md `EventsPage`: at most 1000 events; `more` means call again from `seq` at once. */
export interface EventsResponse {
  events: ServerEvent[];
  /** The caller's own high-water mark (seqs the caller sees have gaps). */
  seq: number;
  more: boolean;
}

export type SubmitResult =
  | { status: "accepted"; seq: number }
  | { status: "already_resolved"; resolution: { choice: Choice; by: "player" | "timeout" } }
  | { status: "rejected"; reason: string }
  | { status: "not_owner" };

/** The server could not be reached or answered 5xx / garbage: try again later. */
export class TransientError extends Error {
  override readonly name = "TransientError";
}

/** The token was refused (401) or a GET was refused as malformed: retrying will not help. */
export class FatalApiError extends Error {
  override readonly name = "FatalApiError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ApiClient {
  state(signal?: AbortSignal): Promise<StateResponse>;
  events(after: number, waitMs: number, signal?: AbortSignal): Promise<EventsResponse>;
  submit(decisionId: number, choice: Choice, signal?: AbortSignal): Promise<SubmitResult>;
}

export interface HttpApiOptions {
  baseUrl: string;
  token: string;
  /** Per-request timeout on top of any long-poll wait. */
  timeoutMs?: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createHttpApi(options: HttpApiOptions): ApiClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function call(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    extraMs: number,
    signal: AbortSignal | undefined,
  ): Promise<{ status: number; json: unknown; date: number | null; mono: number }> {
    const timeout = AbortSignal.timeout(timeoutMs + extraMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      // Never include the URL's query or headers: the message is the cause's message only.
      throw new TransientError(
        `${method} ${path.split("?")[0]} failed: ${error instanceof Error ? error.message : "network error"}`,
      );
    }
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    if (response.status >= 500)
      throw new TransientError(`${method} ${path.split("?")[0]}: HTTP ${response.status}`);
    // 503: the server is shutting down or restarting; retry like a network error.
    if (response.status === 401)
      throw new FatalApiError(401, "the server refused this agent's token (401)");
    const header = response.headers.get("date");
    const date = header === null ? Number.NaN : Date.parse(header);
    return {
      status: response.status,
      json,
      date: Number.isNaN(date) ? null : date,
      mono: performance.now(),
    };
  }

  return {
    async state(signal) {
      const { status, json, date, mono } = await call("GET", "/api/state", undefined, 0, signal);
      if (
        status !== 200 ||
        !isObject(json) ||
        !isObject(json.view) ||
        !Array.isArray(json.decisions)
      ) {
        throw new TransientError(`GET /api/state: unexpected response (HTTP ${status})`);
      }
      const state = json as unknown as StateResponse;
      if (date !== null) state.clock = { server: date, mono };
      return state;
    },
    async events(after, waitMs, signal) {
      const { status, json } = await call(
        "GET",
        `/api/events?after=${after}&waitMs=${waitMs}`,
        undefined,
        waitMs,
        signal,
      );
      if (status !== 200 || !isObject(json) || !Array.isArray(json.events)) {
        throw new TransientError(`GET /api/events: unexpected response (HTTP ${status})`);
      }
      const page = json as unknown as EventsResponse;
      return { events: page.events, seq: page.seq, more: page.more === true };
    },
    async submit(decisionId, choice, signal) {
      const { status, json } = await call(
        "POST",
        `/api/decisions/${decisionId}`,
        { choice },
        0,
        signal,
      );
      const s = isObject(json) ? json.status : undefined;
      if (status === 200 && s === "accepted") return json as unknown as SubmitResult;
      if (status === 200 && s === "already_resolved") return json as unknown as SubmitResult;
      if (status === 422) {
        const reason = isObject(json) && typeof json.reason === "string" ? json.reason : "rejected";
        return { status: "rejected", reason };
      }
      if (status === 403) return { status: "not_owner" };
      // 400 / 413 / 415: the server refused the body before any check; the decision is unchanged.
      // That is a bug on this side, so treat it like a rejection (the loop falls back) rather
      // than stopping the agent.
      if (status === 400 || status === 413 || status === 415) {
        return {
          status: "rejected",
          reason: `the server refused the request body (HTTP ${status})`,
        };
      }
      throw new TransientError(
        `POST /api/decisions/${decisionId}: unexpected response (HTTP ${status})`,
      );
    },
  };
}

/** Capped exponential backoff with jitter: 250 ms doubling to `maxMs`. */
export function backoffMs(attempt: number, maxMs = 5_000): number {
  const base = Math.min(maxMs, 250 * 2 ** Math.min(attempt, 10));
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Retries `fn` on TransientError with capped backoff until it succeeds, `signal` aborts, or the
 * optional `until` time (ms epoch) passes, after which the last error is thrown.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    signal?: AbortSignal;
    /** Give up (rethrow) once `now()` would pass this; a monotonic time by default. */
    until?: number;
    now?: () => number;
    onRetry?: (error: unknown, attempt: number) => void;
  },
): Promise<T> {
  const now = options.now ?? (() => performance.now());
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof TransientError)) throw error;
      const wait = backoffMs(attempt);
      if (options.until !== undefined && now() + wait > options.until) throw error;
      options.onRetry?.(error, attempt);
      await sleep(wait, options.signal);
    }
  }
}
