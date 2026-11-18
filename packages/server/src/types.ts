// The server's public types: game setup, submission results, and what a seat may read. These are
// the shapes the HTTP API serves (docs/API.md); engine types are re-used as they are.

import type {
  Choice,
  GameConfig,
  GameEvent,
  GamePhase,
  OwnDecision,
  PlayerId,
  PlayerView,
  Scores,
} from "@container/engine";

export type SeatKind = "human" | "agent";

/** A seat at game creation. The token is hashed at once and never stored or returned. */
export interface SeatConfig {
  seat: PlayerId;
  name: string;
  kind: SeatKind;
  token: string;
}

/** A seat as everyone may see it. */
export interface SeatInfo {
  seat: PlayerId;
  name: string;
  kind: SeatKind;
}

/**
 * Deadline lengths. Every agent-owned decision gets `agentMs`; a human-owned decision gets
 * `humanMs`, or no deadline when it is null (owner decision R-PROTO-3, the default). A sealed
 * delivery round (the bids, or the runoff) is the exception: it closes at a fixed time, its bid
 * window end, `bidWindowMs` after it opens, the same for all its bidders, the human included, so
 * every bid decision of the round and the round's `roundClose` get that deadline (R-AUC-7, owner
 * decision 2026-11-18). Without `bidWindowMs` (game files and databases written before that
 * decision) the window is `defaultBidWindowMs(agentMs)`.
 */
export interface Deadlines {
  agentMs: number;
  humanMs: number | null;
  bidWindowMs?: number;
}

/** The bid window when none is given: min(60 s, agentMs). */
export function defaultBidWindowMs(agentMs: number): number {
  return Math.min(60_000, agentMs);
}

/** The bid window of `deadlines`: its `bidWindowMs`, or the default. */
export function bidWindowOf(deadlines: Deadlines): number {
  return deadlines.bidWindowMs ?? defaultBidWindowMs(deadlines.agentMs);
}

export interface GameSetup {
  /** Includes the seed. Stored in the database; never returned by any method. */
  config: GameConfig;
  /** Exactly one per seat 0..players-1. */
  seats: SeatConfig[];
  deadlines: Deadlines;
}

export type ResolvedBy = "player" | "timeout";

/** A stored resolution, as echoed to the decision's owner. */
export interface StoredResolution {
  choice: Choice;
  by: ResolvedBy;
}

/**
 * The reply to a submission (specs/README.md obligation 2, R-PROTO-2), in check order:
 * - `not_owner`: the id is unknown or belongs to another seat; the two are indistinguishable;
 * - `already_resolved`: the stored resolution, to its owner only, whatever choice was resubmitted;
 * - `rejected`: the choice is illegal; the decision stays open (the reason may quote the
 *   submitter's own cash, which is why ownership is checked first);
 * - `accepted`: applied; `seq` is the submitter's event high-water mark after the commit.
 */
export type SubmitResult =
  | { status: "accepted"; seq: number }
  | { status: "already_resolved"; resolution: StoredResolution }
  | { status: "rejected"; reason: string }
  | { status: "not_owner" };

/** One of the caller's own open decisions with its legal moves and its deadline. */
export type OpenDecision = OwnDecision & {
  /** ISO 8601, or null when the decision has no deadline (the human, by default). */
  deadline: string | null;
};

/** `GET /api/state`. */
export interface SeatState {
  gameId: string;
  you: PlayerId;
  seats: SeatInfo[];
  /**
   * The caller's event high-water mark: the seq (in the caller's own sequence) of the last event
   * the caller may see, i.e. how many it may see (0: none).
   */
  seq: number;
  phase: GamePhase;
  /** The engine's `viewFor(state, you)`. */
  view: PlayerView;
  /** Only the caller's own open decisions. */
  decisions: OpenDecision[];
  /** Only once `phase` is "finished". */
  scores?: Scores;
}

/**
 * An event as served: the engine event plus its sequence number in the caller's own sequence
 * (1, 2, 3, ... over the events the caller may see, without gaps) and its commit time.
 */
export type ServedEvent = GameEvent & { seq: number; at: string };

/** `GET /api/events`. */
export interface EventsPage {
  /** Events visible to the caller with seq > `after`, in order, at most one page. */
  events: ServedEvent[];
  /** The seq of the last event returned; when none, the caller's high-water mark. */
  seq: number;
  /** True when the page was full and more visible events follow: ask again from `seq`. */
  more: boolean;
}

/** One entry of the resolution log (the replay source). Internal: it holds sealed bids. */
export interface ResolutionRecord {
  n: number;
  decisionId: number;
  choice: Choice;
  by: ResolvedBy;
  /** Epoch milliseconds. */
  at: number;
}
