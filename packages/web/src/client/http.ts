// The real server client (docs/API.md). This module is the only place that knows URLs, headers and
// status codes; the rest of the UI talks to the `GameClient` interface.

import type { Choice } from "@container/engine";
import {
  AuthError,
  type EventsPage,
  type GameClient,
  type StateSnapshot,
  type SubmitResult,
  TransportError,
} from "./api.js";

export interface HttpClientOptions {
  /** Origin and path prefix of the server, e.g. "" (same origin) or "http://127.0.0.1:4173". */
  baseUrl?: string;
  token: string;
  fetch?: typeof fetch;
  /**
   * Waits before re-sending a decision after a network error or a 503 (server restarting).
   * Re-sending is safe: a decision that was already resolved answers `already_resolved`.
   */
  submitRetryMs?: readonly number[];
  /** Gives up on one POST after this long (then retries). */
  submitTimeoutMs?: number;
}

/** Plain words for a submission the server could not take (never a game rule: those are 422). */
function submitFailure(status: number): string {
  switch (status) {
    case 400:
      return "The server could not read that choice (a bug in this page; reloading may help).";
    case 404:
      return "That decision does not exist on this server (reload the page).";
    case 413:
      return "That choice was too large for the server.";
    case 415:
      return "The server refused the request format (a bug in this page).";
    case 500:
      return "The game server hit an internal error.";
    default:
      return `The game server answered ${status}.`;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HttpClient implements GameClient {
  readonly mode = "live" as const;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly submitRetryMs: readonly number[];
  private readonly submitTimeoutMs: number;

  constructor(options: HttpClientOptions) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.submitRetryMs = options.submitRetryMs ?? [250, 750, 1500, 3000];
    this.submitTimeoutMs = options.submitTimeoutMs ?? 15_000;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/json");
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new TransportError("Cannot reach the game server.");
    }
    if (response.status === 401) throw new AuthError();
    return response;
  }

  private async json(response: Response): Promise<unknown> {
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new TransportError(`Unexpected reply from the server (${response.status}).`);
    }
  }

  async getState(signal?: AbortSignal): Promise<StateSnapshot> {
    const response = await this.request("/api/state", signal ? { signal } : {});
    if (!response.ok) throw new TransportError(`State request failed (${response.status}).`);
    const body = await this.json(response);
    if (!isRecord(body) || !isRecord(body.view) || typeof body.seq !== "number") {
      throw new TransportError("Malformed state from the server.");
    }
    return body as unknown as StateSnapshot;
  }

  async getEvents(after: number, waitMs: number, signal?: AbortSignal): Promise<EventsPage> {
    const query = `after=${encodeURIComponent(String(after))}&waitMs=${Math.max(0, Math.min(25_000, Math.round(waitMs)))}`;
    const response = await this.request(`/api/events?${query}`, signal ? { signal } : {});
    if (!response.ok) throw new TransportError(`Events request failed (${response.status}).`);
    const body = await this.json(response);
    if (!isRecord(body) || !Array.isArray(body.events) || typeof body.seq !== "number") {
      throw new TransportError("Malformed events from the server.");
    }
    const page = body as unknown as EventsPage;
    return { ...page, more: body.more === true };
  }

  async submit(decisionId: number, choice: Choice): Promise<SubmitResult> {
    let response: Response | null = null;
    let failure = "Cannot reach the game server.";
    for (let attempt = 0; attempt <= this.submitRetryMs.length; attempt++) {
      if (attempt > 0) await sleep(this.submitRetryMs[attempt - 1] ?? 0);
      try {
        const r = await this.request(`/api/decisions/${encodeURIComponent(String(decisionId))}`, {
          // A hung server must not leave "Sending…" forever: time out and retry.
          signal: AbortSignal.timeout(this.submitTimeoutMs),
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        });
        if (r.status === 503 || r.status === 502 || r.status === 504) {
          failure = "The game server is restarting.";
          continue;
        }
        response = r;
        break;
      } catch (error) {
        if (error instanceof TransportError) {
          failure = error.message;
          continue;
        }
        if (error instanceof AuthError) return { status: "auth" };
        throw error;
      }
    }
    if (!response) return { status: "error", message: failure, unconfirmed: true };
    let body: unknown = null;
    try {
      body = (await response.json()) as unknown;
    } catch {
      body = null;
    }
    const status = isRecord(body) ? body.status : undefined;
    if (response.status === 200 && status === "accepted" && isRecord(body)) {
      return { status: "accepted", seq: typeof body.seq === "number" ? body.seq : 0 };
    }
    if (response.status === 200 && status === "already_resolved" && isRecord(body)) {
      return body as unknown as SubmitResult;
    }
    if (response.status === 422) {
      const reason = isRecord(body) && typeof body.reason === "string" ? body.reason : "Not legal.";
      return { status: "rejected", reason };
    }
    if (response.status === 403) return { status: "not_owner" };
    return { status: "error", message: submitFailure(response.status) };
  }

  close(): void {}
}
