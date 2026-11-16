// The UI state: the latest authoritative snapshot (`/api/state`) plus the event log folded from
// the event stream. Pure and idempotent: replaying a page, receiving an event twice, or pages
// arriving out of order (an older page after a newer one) changes nothing beyond inserting the
// events not seen yet, by seq. The view always comes from a snapshot; events drive the log and
// the animations.

import type { EventsPage, SeqEvent, StateSnapshot } from "../client/api.js";

export type ConnectionStatus = "connecting" | "live" | "reconnecting" | "auth" | "error";

export interface EventBatch {
  /** Increases with every batch that added at least one event. */
  id: number;
  events: SeqEvent[];
  /**
   * False for history the user did not watch happen (the initial load, catch-up after a
   * reconnect or resync, events older than ones already shown): the board just shows the result.
   */
  animate: boolean;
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
  | {
      type: "events";
      after: number;
      page: EventsPage;
      /** History being loaded (initial load, resync): log it, do not animate it. */
      catchUp?: boolean;
    }
  | { type: "status"; status: ConnectionStatus; error?: string | null }
  | { type: "reset" };

export const initialState: UIState = {
  status: "connecting",
  error: null,
  snapshot: null,
  events: [],
  eventSeq: 0,
  batch: { id: 0, events: [], animate: false },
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
      const seen = new Set(state.events.map((e) => e.seq));
      const oldest = state.events[0]?.seq ?? 0;
      const fresh = page.events
        .filter((e) => !seen.has(e.seq) && (state.events.length < LOG_LIMIT || e.seq > oldest))
        .sort((a, b) => a.seq - b.seq)
        .filter((e, i, list) => i === 0 || list[i - 1]?.seq !== e.seq);
      if (fresh.length === 0) return state;
      const late = (fresh[0]?.seq ?? 0) < state.eventSeq;
      const events = late
        ? [...state.events, ...fresh].sort((a, b) => a.seq - b.seq)
        : [...state.events, ...fresh];
      const trimmed = events.length > LOG_LIMIT ? events.slice(events.length - LOG_LIMIT) : events;
      const eventSeq = Math.max(state.eventSeq, fresh[fresh.length - 1]?.seq ?? 0);
      return {
        ...state,
        events: trimmed,
        eventSeq,
        batch: {
          id: state.batch.id + 1,
          events: fresh,
          animate: !action.catchUp && !late,
        },
        stale: (state.snapshot?.seq ?? 0) < eventSeq,
      };
    }
  }
}
