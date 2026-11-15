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
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HttpClient implements GameClient {
  readonly mode = "live" as const;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpClientOptions) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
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
    return body as unknown as EventsPage;
  }

  async submit(decisionId: number, choice: Choice): Promise<SubmitResult> {
    let response: Response;
    try {
      response = await this.request(`/api/decisions/${encodeURIComponent(String(decisionId))}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice }),
      });
    } catch (error) {
      if (error instanceof TransportError) return { status: "error", message: error.message };
      throw error;
    }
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
    return { status: "error", message: `The server answered ${response.status}.` };
  }

  close(): void {}
}
