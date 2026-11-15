// The UI state: the latest authoritative snapshot (`/api/state`) plus the event log folded from
// the event stream. Pure and idempotent: replaying a page, or receiving an event twice, changes
// nothing. The view always comes from a snapshot; events drive the log and the animations.

import type { EventsPage, SeqEvent, StateSnapshot } from "../client/api.js";

export type ConnectionStatus = "connecting" | "live" | "reconnecting" | "auth" | "error";

export interface EventBatch {
  /** Increases with every batch that added at least one event. */
  id: number;
  events: SeqEvent[];
}

export interface UIState {
  status: ConnectionStatus;
  error: string | null;
  snapshot: StateSnapshot | null;
  /** Every event seen, by ascending seq, each once. */
  events: SeqEvent[];
  /** Highest event seq folded. */
  eventSeq: number;
  /** The newest batch of events, for animations. */
  batch: EventBatch;
  /** Set when the stream went backwards or skipped: the session reloads state and history. */
  resync: boolean;
  /** Set when events arrived that the snapshot does not reflect yet. */
  stale: boolean;
}

export type Action =
  | { type: "snapshot"; snapshot: StateSnapshot }
  | { type: "events"; after: number; page: EventsPage }
  | { type: "status"; status: ConnectionStatus; error?: string | null }
  | { type: "reset" };

export const initialState: UIState = {
  status: "connecting",
  error: null,
  snapshot: null,
  events: [],
  eventSeq: 0,
  batch: { id: 0, events: [] },
  resync: false,
  stale: false,
};

/** The events of the log at most `limit` long, newest last. */
export const LOG_LIMIT = 2000;

export function reduce(state: UIState, action: Action): UIState {
  switch (action.type) {
    case "reset":
      return { ...initialState, status: state.status };
    case "status":
      return { ...state, status: action.status, error: action.error ?? null };
    case "snapshot": {
      const current = state.snapshot;
      const { snapshot } = action;
      if (current && current.gameId !== snapshot.gameId) {
        // Another game behind the same URL: start over.
        return { ...initialState, status: state.status, snapshot, resync: true };
      }
      if (current && snapshot.seq < current.seq) return state; // an older answer arriving late
      // A snapshot ahead of the events is fine: the event loop fetches the missing ones next.
      return { ...state, snapshot, stale: snapshot.seq < state.eventSeq };
    }
    case "events": {
      const { page, after } = action;
      if (page.seq < after) {
        // The server's history is shorter than ours (restart with a fresh log): resync.
        return { ...state, resync: true };
      }
      const fresh = page.events
        .filter((e) => e.seq > state.eventSeq)
        .sort((a, b) => a.seq - b.seq)
        .filter((e, i, list) => i === 0 || list[i - 1]?.seq !== e.seq);
      if (fresh.length === 0) return state;
      const events = [...state.events, ...fresh];
      const trimmed = events.length > LOG_LIMIT ? events.slice(events.length - LOG_LIMIT) : events;
      const eventSeq = fresh[fresh.length - 1]?.seq ?? state.eventSeq;
      return {
        ...state,
        events: trimmed,
        eventSeq,
        batch: { id: state.batch.id + 1, events: fresh },
        stale: (state.snapshot?.seq ?? 0) < eventSeq,
      };
    }
  }
}
