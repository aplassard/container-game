import { describe, expect, it } from "vitest";
import type { EventsPage, SeqEvent, StateSnapshot } from "../src/client/api.js";
import { LocalClient } from "../src/local/local-client.js";
import {
  type Action,
  initialState,
  LOG_LIMIT,
  reduce,
  type UIState,
} from "../src/store/reducer.js";

function ev(seq: number, player = 0): SeqEvent {
  return {
    type: "turnStarted",
    player,
    visibility: { to: "all" },
    seq,
    at: "2026-01-01T00:00:00Z",
  };
}

function page(events: SeqEvent[], seq?: number): EventsPage {
  return { events, seq: seq ?? events[events.length - 1]?.seq ?? 0, more: false };
}

async function snapshot(seq = 0, gameId = "g1"): Promise<StateSnapshot> {
  const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0 });
  client.close();
  const s = await client.getState();
  return { ...s, seq, gameId };
}

function run(actions: Action[], from: UIState = initialState): UIState {
  return actions.reduce(reduce, from);
}

describe("state reducer", () => {
  it("folds events in order, each once, whatever the duplication or order of pages", () => {
    const a = run([
      { type: "events", after: 0, page: page([ev(1), ev(2), ev(4)]) },
      { type: "events", after: 0, page: page([ev(1), ev(2), ev(4)]) },
      { type: "events", after: 4, page: page([ev(4), ev(7), ev(5)]) },
    ]);
    expect(a.events.map((e) => e.seq)).toEqual([1, 2, 4, 5, 7]);
    expect(a.eventSeq).toBe(7);
  });

  it("returns the same state object when nothing is new (idempotent)", () => {
    const a = run([{ type: "events", after: 0, page: page([ev(1), ev(2)]) }]);
    const b = reduce(a, { type: "events", after: 2, page: page([ev(2)], 2) });
    expect(b).toBe(a);
    const c = reduce(a, { type: "events", after: 2, page: page([], 2) });
    expect(c).toBe(a);
  });

  it("numbers each batch that added events, for the animations", () => {
    const a = run([
      { type: "events", after: 0, page: page([ev(1)]) },
      { type: "events", after: 1, page: page([ev(1)]) },
      { type: "events", after: 1, page: page([ev(3)]) },
    ]);
    expect(a.batch.id).toBe(2);
    expect(a.batch.events.map((e) => e.seq)).toEqual([3]);
  });

  it("marks the snapshot stale until a snapshot at least as new as the events arrives", async () => {
    const s0 = await snapshot(0);
    const a = run([
      { type: "snapshot", snapshot: s0 },
      { type: "events", after: 0, page: page([ev(1), ev(2)]) },
    ]);
    expect(a.stale).toBe(true);
    const b = reduce(a, { type: "snapshot", snapshot: { ...s0, seq: 2 } });
    expect(b.stale).toBe(false);
  });

  it("ignores an older snapshot that arrives late", async () => {
    const s5 = await snapshot(5);
    const a = run([{ type: "snapshot", snapshot: s5 }]);
    const b = reduce(a, { type: "snapshot", snapshot: { ...s5, seq: 3 } });
    expect(b).toBe(a);
  });

  it("asks for a resync when the server's history is behind ours (restart with a fresh log)", () => {
    const a = run([{ type: "events", after: 0, page: page([ev(1), ev(9)]) }]);
    const b = reduce(a, { type: "events", after: 9, page: page([], 4) });
    expect(b.resync).toBe(true);
    const c = reduce(b, { type: "reset" });
    expect(c.events).toEqual([]);
    expect(c.resync).toBe(false);
  });

  it("starts over when a snapshot is for another game", async () => {
    const s1 = await snapshot(2, "g1");
    const a = run([
      { type: "snapshot", snapshot: s1 },
      { type: "events", after: 0, page: page([ev(1), ev(2)]) },
    ]);
    const b = reduce(a, { type: "snapshot", snapshot: { ...s1, gameId: "g2" } });
    expect(b.events).toEqual([]);
    expect(b.resync).toBe(true);
    expect(b.snapshot?.gameId).toBe("g2");
  });

  it("drops duplicates inside one page", () => {
    const a = run([{ type: "events", after: 0, page: page([ev(3), ev(1), ev(3), ev(1)]) }]);
    expect(a.events.map((e) => e.seq)).toEqual([1, 3]);
  });

  it("inserts events from an older page that arrives after a newer one", () => {
    const a = run([
      { type: "events", after: 4, page: page([ev(5), ev(6)]) },
      { type: "events", after: 0, page: page([ev(1), ev(2), ev(5)]) },
    ]);
    expect(a.events.map((e) => e.seq)).toEqual([1, 2, 5, 6]);
    expect(a.eventSeq).toBe(6);
    // Late history is never animated.
    expect(a.batch.animate).toBe(false);
  });

  it("animates live events but not catch-up history", () => {
    const a = run([{ type: "events", after: 0, page: page([ev(1)]), catchUp: true }]);
    expect(a.batch.animate).toBe(false);
    const b = reduce(a, { type: "events", after: 1, page: page([ev(2)]) });
    expect(b.batch.animate).toBe(true);
  });

  it("keeps the newest events when the log is trimmed", () => {
    const many = Array.from({ length: LOG_LIMIT + 5 }, (_, i) => ev(i + 1));
    const a = run([{ type: "events", after: 0, page: page(many) }]);
    expect(a.events.length).toBe(LOG_LIMIT);
    expect(a.events[0]?.seq).toBe(6);
    expect(a.events[a.events.length - 1]?.seq).toBe(LOG_LIMIT + 5);
  });

  it("takes a snapshot with the same seq (a decision resolved without new visible events)", async () => {
    const s5 = await snapshot(5);
    const a = run([{ type: "snapshot", snapshot: s5 }]);
    const again = { ...s5, decisions: [] };
    const b = reduce(a, { type: "snapshot", snapshot: again });
    expect(b.snapshot).toBe(again);
  });

  it("tracks the connection status", () => {
    const a = reduce(initialState, { type: "status", status: "reconnecting", error: "down" });
    expect(a.status).toBe("reconnecting");
    expect(a.error).toBe("down");
    expect(reduce(a, { type: "status", status: "live" }).error).toBeNull();
  });
});
