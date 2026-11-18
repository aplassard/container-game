// The shapes of the server API (docs/API.md) as the web UI sees them, and the `GameClient`
// interface that both the real HTTP client and the in-browser demo client implement. Everything
// the UI knows about the game comes through this interface: it never sees a GameState.

import type {
  Choice,
  GameEvent,
  GamePhase,
  OwnDecision,
  PlayerId,
  PlayerView,
  Scores,
} from "@container/engine";

export type SeatKind = "human" | "agent";

export interface SeatInfo {
  seat: PlayerId;
  name: string;
  kind: SeatKind;
}

/**
 * Someone else's open decision as served. `deadline` is optional: the server sends it (ISO time)
 * for agent seats whose decisions time out; it is absent or null when there is none.
 */
export type WaitingDecision = PlayerView["waitingFor"][number] & { deadline?: string | null };

/** The redacted view as served: the engine's `PlayerView`, with optional deadlines on `waitingFor`. */
export type ServedView = PlayerView & { waitingFor: WaitingDecision[] };

/** One of the caller's own open decisions, with its legal moves and optional deadline. */
export type OpenDecision = OwnDecision & { deadline: string | null };

/** `GET /api/state`. */
export interface StateSnapshot {
  gameId: string;
  you: PlayerId;
  seats: SeatInfo[];
  /** The caller's event high-water mark when the snapshot was taken. */
  seq: number;
  phase: GamePhase;
  view: ServedView;
  decisions: OpenDecision[];
  scores?: Scores;
}

/**
 * An event as served: the engine event plus its sequence number in this seat's own sequence
 * (1, 2, 3, ... over the events it may see) and its timestamp.
 */
export type SeqEvent = GameEvent & { seq: number; at: string };

/** `GET /api/events`. */
export interface EventsPage {
  events: SeqEvent[];
  /** The caller's high-water mark (never the global count). */
  seq: number;
  /**
   * More events are waiting (pages hold at most 1000): call again from `seq` at once, with
   * `waitMs=0` (a catch-up page never long-polls).
   */
  more: boolean;
}

/** `POST /api/decisions/:id`, normalised. */
export type SubmitResult =
  | { status: "accepted"; seq: number }
  | {
      status: "already_resolved";
      resolution: { choice: Choice; by: "player" | "timeout" };
    }
  | { status: "rejected"; reason: string }
  | { status: "not_owner" }
  /** The seat token was refused (401): the session stops and the page says so. */
  | { status: "auth" }
  /**
   * `unconfirmed`: every attempt failed in transit, so the choice may or may not have reached the
   * server; the caller should look at the state again rather than say it was not sent.
   */
  | { status: "error"; message: string; unconfirmed?: boolean };

export interface GameClient {
  /** A short label for the status bar: "demo" or "live". */
  readonly mode: "demo" | "live";
  getState(signal?: AbortSignal): Promise<StateSnapshot>;
  /** Long-poll: resolves at once when events after `after` exist, else after up to `waitMs`. */
  getEvents(after: number, waitMs: number, signal?: AbortSignal): Promise<EventsPage>;
  submit(decisionId: number, choice: Choice): Promise<SubmitResult>;
  /** Stops background work (bots, timers). */
  close(): void;
}

/** A transport failure the caller may retry (network down, 5xx, server restarting). */
export class TransportError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "TransportError";
    this.status = status;
  }
}

/** The token was refused (401): retrying will not help. */
export class AuthError extends Error {
  constructor(message = "This link's player token was not accepted.") {
    super(message);
    this.name = "AuthError";
  }
}
