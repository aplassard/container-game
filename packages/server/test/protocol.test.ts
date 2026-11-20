// Conformance tests for the submit / timeout protocol (specs/ActionSubmit.tla, R-PROTO-1..8):
// specs/README.md obligations 1-6, 14 (server side) and 15, one describe block per obligation.

import type { GameEvent } from "@container/engine";
import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/clock.js";
import { GameServer, ROUND_CLOSE_REASON, resolutionLogOf } from "../src/game-server.js";
import { createLogger } from "../src/log.js";
import type { ServedEvent } from "../src/types.js";
import {
  AGENT_MS,
  allOpen,
  assert,
  chooseFromState,
  createServer,
  ownDecision,
  playToEnd,
  playUntil,
  Rng,
  randomStep,
  setup,
  WINDOW_MS,
} from "./helpers.js";

function allEvents(server: GameServer, seat: number): ServedEvent[] {
  const out: ServedEvent[] = [];
  let after = 0;
  for (;;) {
    const page = server.eventsFor(seat, after);
    out.push(...page.events);
    after = page.seq;
    if (!page.more) return out;
  }
}

/** The seat with an open decision of `kind`, and the decision. */
function findOpen(server: GameServer, kind: string) {
  return allOpen(server).find((o) => o.decision.kind === kind);
}

describe("obligation 1: decision ids", () => {
  it("are unique and monotonic, never reused, and every submission names one", () => {
    const { server } = createServer();
    const rng = new Rng(11);
    const initial = allOpen(server).map((o) => o.decision.id);
    playToEnd(server, rng);
    const opened = allEvents(server, 0)
      .filter((e): e is ServedEvent & { type: "decisionOpened" } => e.type === "decisionOpened")
      .map((e) => e.decision.id);
    const ids = [...initial, ...opened];
    for (let i = 1; i < ids.length; i++) expect(ids[i]).toBeGreaterThan(ids[i - 1] ?? -1);
    const resolved = resolutionLogOf(server).map((r) => r.decisionId);
    expect(new Set(resolved).size).toBe(resolved.length);
    expect([...resolved].sort((a, b) => a - b)).toEqual(ids);
    server.close();
  });

  it("a submission for an id not yet issued is not_owner and never resolves a later decision", () => {
    const { server } = createServer();
    const first = ownDecision(server, 0);
    assert(first, "seat 0 opens the game");
    const future = first.id + 1;
    expect(server.submit(0, future, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    expect(server.submit(0, first.id, { kind: "endTurn" }).status).toBe("accepted");
    // The id is issued now, to seat 1; seat 0's earlier submission did not touch it.
    const next = ownDecision(server, 1);
    expect(next?.id).toBe(future);
    expect(resolutionLogOf(server).map((r) => r.decisionId)).toEqual([first.id]);
    for (const bad of ["1", 1.5, -1, null, undefined, Number.NaN, 2 ** 60]) {
      expect(server.submit(1, bad, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    }
    server.close();
  });
});

describe("obligation 2: check order (R-PROTO-2)", () => {
  it("ownership first: another seat's id and an unknown id give the same not_owner", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    const forged = server.submit(1, d.id, { kind: "endTurn" });
    const unknown = server.submit(1, 999_999, { kind: "endTurn" });
    const illegal = server.submit(1, d.id, { kind: "nonsense" });
    expect(forged).toEqual({ status: "not_owner" });
    expect(unknown).toEqual(forged);
    expect(illegal).toEqual(forged);
    expect(JSON.stringify(forged)).toBe(JSON.stringify(unknown));
    expect(resolutionLogOf(server)).toEqual([]);
    expect(ownDecision(server, 0)?.id).toBe(d.id);
    server.close();
  });

  it("a stored resolution is never echoed to anyone but its owner", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    expect(server.submit(0, d.id, { kind: "endTurn" }).status).toBe("accepted");
    for (const seat of [1, 2]) {
      expect(server.submit(seat, d.id, { kind: "endTurn" })).toEqual({ status: "not_owner" });
    }
    expect(server.submit(0, d.id, { kind: "endTurn" })).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "player" },
    });
    server.close();
  });

  it("already-resolved comes before legality: an illegal resubmission gets the stored resolution", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    server.submit(0, d.id, { kind: "endTurn" });
    for (const choice of [{ kind: "nonsense" }, null, "x", { kind: "takeLoan", count: 99 }]) {
      expect(server.submit(0, d.id, choice)).toEqual({
        status: "already_resolved",
        resolution: { choice: { kind: "endTurn" }, by: "player" },
      });
    }
    server.close();
  });

  it("an illegal choice is rejected, the decision stays open and nothing changes", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    const before = [0, 1, 2].map((s) => JSON.stringify(server.stateFor(s)));
    for (const choice of [
      { kind: "takeLoan", count: 3 },
      { kind: "deliveryBid", amount: 1 },
      { kind: "endTurn", extra: 1 },
      undefined,
      () => 1,
    ]) {
      const result = server.submit(0, d.id, choice);
      expect(result.status).toBe("rejected");
    }
    const cyclic: Record<string, unknown> = { kind: "endTurn" };
    cyclic.self = cyclic;
    expect(server.submit(0, d.id, cyclic)).toEqual({
      status: "rejected",
      reason: "malformed choice",
    });
    expect(server.submit(0, d.id, { kind: "x".repeat(70_000) })).toEqual({
      status: "rejected",
      reason: "choice too large",
    });
    expect([0, 1, 2].map((s) => JSON.stringify(server.stateFor(s)))).toEqual(before);
    expect(resolutionLogOf(server)).toEqual([]);
    expect(server.submit(0, d.id, { kind: "endTurn" }).status).toBe("accepted");
    server.close();
  });

  it("a rejection that quotes the owner's cash never reaches another seat", () => {
    const { server } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => findOpen(server, "deliveryBid") !== undefined);
    const bid = findOpen(server, "deliveryBid");
    assert(bid, "a delivery auction is open");
    const cash = server.stateFor(bid.seat).view.you.cash;
    const huge = { kind: "deliveryBid", amount: cash + 1000 };
    const own = server.submit(bid.seat, bid.decision.id, huge);
    assert(own.status === "rejected", "an unaffordable bid is rejected");
    // The test is not vacuous: the owner's reason does quote its cash in hand.
    expect(own.reason).toContain(`$${cash}`);
    for (const { seat } of server.seatList()) {
      if (seat === bid.seat) continue;
      const other = server.submit(seat, bid.decision.id, huge);
      expect(other).toEqual({ status: "not_owner" });
      expect(JSON.stringify(other)).not.toContain(String(cash));
    }
    server.close();
  });

  it("the stored choice is the validated plain-JSON snapshot of what was submitted", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    let reads = 0;
    const tricky = {
      get kind() {
        reads += 1;
        return reads === 1 ? "endTurn" : "takeLoan";
      },
    };
    expect(server.submit(0, d.id, tricky).status).toBe("accepted");
    expect(resolutionLogOf(server)[0]?.choice).toEqual({ kind: "endTurn" });
    server.close();
  });
});

describe("obligation 3: one transaction per resolution", () => {
  const stages = ["decision", "resolution", "events", "opened", "beforeCommit"] as const;
  for (const stage of stages) {
    it(`a failure at stage "${stage}" persists nothing and changes nothing in memory`, () => {
      let armed = false;
      const { server, path, clock } = createServer(setup(), {
        faults: {
          apply: (s) => {
            if (armed && s === stage) throw new Error(`injected failure at ${s}`);
          },
        },
      });
      const rng = new Rng(17);
      for (let i = 0; i < 12; i++) randomStep(server, rng);
      const states = [0, 1, 2].map((s) => JSON.stringify(server.stateFor(s)));
      const events = [0, 1, 2].map((s) => JSON.stringify(server.eventsFor(s, 0)));
      const log = resolutionLogOf(server);
      const open = allOpen(server)[0];
      assert(open, "a decision is open");
      const choice = chooseFromState(server, open.seat, open.decision, rng);
      armed = true;
      expect(() => server.submit(open.seat, open.decision.id, choice)).toThrow(/injected/);
      expect([0, 1, 2].map((s) => JSON.stringify(server.stateFor(s)))).toEqual(states);
      expect([0, 1, 2].map((s) => JSON.stringify(server.eventsFor(s, 0)))).toEqual(events);
      expect(resolutionLogOf(server)).toEqual(log);
      // A timeout failing the same way changes nothing either.
      clock.advance(AGENT_MS);
      expect(resolutionLogOf(server)).toEqual(log);
      server.close();
      // The database held exactly what memory held; the reopened server re-armed the overdue
      // deadline and fired it at once, which is the only new resolution.
      const reopened = GameServer.open(path, { clock: clock });
      const after = resolutionLogOf(reopened);
      expect(after.slice(0, log.length)).toEqual(log);
      expect(after.slice(log.length)).toMatchObject([
        { decisionId: open.decision.id, by: "timeout" },
      ]);
      expect(reopened.submit(open.seat, open.decision.id, choice)).toMatchObject({
        status: "already_resolved",
        resolution: { by: "timeout" },
      });
      reopened.close();
    });
  }

  it("a crash after the commit, before the reply, keeps the resolution exactly once", () => {
    let armed = false;
    const { server, path, clock } = createServer(setup(), {
      faults: {
        apply: (s) => {
          if (armed && s === "afterCommit") throw new Error("crash after commit");
        },
      },
    });
    const rng = new Rng(4);
    for (let i = 0; i < 8; i++) randomStep(server, rng);
    const open = allOpen(server)[0];
    assert(open, "a decision is open");
    const choice = chooseFromState(server, open.seat, open.decision, rng);
    const before = resolutionLogOf(server).length;
    armed = true;
    expect(() => server.submit(open.seat, open.decision.id, choice)).toThrow(/crash/);
    expect(server.isOpen).toBe(false);
    expect(() => server.stateFor(0)).toThrow(/reopened/);
    server.close();
    const reopened = GameServer.open(path, { clock });
    // The client never got its reply and retries: it gets the stored resolution.
    expect(reopened.submit(open.seat, open.decision.id, choice)).toEqual({
      status: "already_resolved",
      resolution: { choice: JSON.parse(JSON.stringify(choice)), by: "player" },
    });
    const log = resolutionLogOf(reopened);
    expect(log.length).toBe(before + 1);
    expect(log.filter((r) => r.decisionId === open.decision.id).length).toBe(1);
    reopened.close();
  });

  it("a round closes and reveals in one transaction, its fixed close, not with its last bid", () => {
    const { server, clock } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => findOpen(server, "deliveryBid") !== undefined);
    const t0 = clock.now();
    const revealed = () =>
      server.eventsFor(0, 0).events.filter((e) => e.type === "bidsRevealed").length;
    for (;;) {
      const bid = findOpen(server, "deliveryBid");
      if (!bid) break;
      const n = resolutionLogOf(server).length;
      server.submit(bid.seat, bid.decision.id, { kind: "deliveryBid", amount: 0 });
      expect(revealed()).toBe(0);
      expect(resolutionLogOf(server).length).toBe(n + 1);
    }
    // Every bid is in; the round stays open until its window end (R-AUC-7).
    clock.advanceTo(t0 + WINDOW_MS - 1);
    expect(revealed()).toBe(0);
    const n = resolutionLogOf(server).length;
    clock.advanceTo(t0 + WINDOW_MS);
    expect(revealed()).toBe(1);
    const closed = resolutionLogOf(server, n);
    expect(closed.map((r) => [r.choice.kind, r.by])).toEqual([["roundClose", "timeout"]]);
    // The next phase's decisions were opened by that same transaction: a runoff (all bid $0).
    expect(findOpen(server, "runoffBid")).toBeDefined();
    server.close();
  });

  it("no one submits a round's close: the seller gets the same rejection whatever the bids", () => {
    const { server, clock } = createServer();
    playUntil(server, new Rng(3), () => findOpen(server, "deliveryBid") !== undefined);
    const close = server
      .eventsFor(0, 0)
      .events.filter((e) => e.type === "decisionOpened" && e.decision.kind === "roundClose")
      .at(-1);
    assert(close?.type === "decisionOpened", "a roundClose");
    const seller = close.decision.player;
    const replies = [server.submit(seller, close.decision.id, { kind: "roundClose" })];
    for (const o of allOpen(server)) {
      server.submit(o.seat, o.decision.id, { kind: "deliveryBid", amount: 0 });
      replies.push(server.submit(seller, close.decision.id, { kind: "roundClose" }));
    }
    expect(new Set(replies.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(replies[0]).toEqual({ status: "rejected", reason: ROUND_CLOSE_REASON });
    const other = (seller + 1) % 3;
    expect(server.submit(other, close.decision.id, { kind: "roundClose" })).toEqual({
      status: "not_owner",
    });
    expect(findOpen(server, "runoffBid")).toBeUndefined();
    // Once the round has closed, the seller's resubmission is echoed like any resolved decision.
    clock.advance(WINDOW_MS);
    expect(server.submit(seller, close.decision.id, { kind: "roundClose" })).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "roundClose" }, by: "timeout" },
    });
    server.close();
  });
});

describe("obligation 4: timeouts are compare-and-set, with the default choices", () => {
  it("a timeout after a submission is a no-op; a submission after a timeout gets the stored default", () => {
    const { server, clock } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    clock.advance(AGENT_MS - 1);
    expect(server.timeout(d.id)).toBe(false); // not due yet
    expect(server.submit(0, d.id, { kind: "endTurn" }).status).toBe("accepted");
    clock.advance(1);
    // The timer "fired" for d (it was armed) but d is closed: nothing happens.
    expect(server.timeout(d.id)).toBe(false);
    expect(resolutionLogOf(server).length).toBe(1);

    const next = ownDecision(server, 1);
    assert(next, "seat 1 is next");
    clock.advance(AGENT_MS);
    expect(resolutionLogOf(server).at(-1)).toMatchObject({ decisionId: next.id, by: "timeout" });
    expect(server.submit(1, next.id, { kind: "takeLoan", count: 1 })).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "timeout" },
    });
    expect(server.timeout(next.id)).toBe(false);
    expect(resolutionLogOf(server).length).toBe(2);
    server.close();
  });

  it("the timer firing and the timeout applying later re-checks the decision (no double resolution)", () => {
    const { server, clock } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    clock.advance(AGENT_MS); // fired and applied
    expect(resolutionLogOf(server).map((r) => r.decisionId)).toEqual([d.id]);
    // A stale second application (as if the timer had fired twice) is a no-op.
    expect(server.timeout(d.id)).toBe(false);
    expect(server.timeout(123_456)).toBe(false);
    expect(resolutionLogOf(server).map((r) => r.decisionId)).toEqual([d.id]);
    server.close();
  });

  it("a missed turn move is a pass: the turn ends", () => {
    const { server, clock } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    clock.advance(AGENT_MS);
    const events = server.eventsFor(2, 0).events.map((e) => e.type);
    expect(events).toContain("turnEnded");
    expect(server.stateFor(0).decisions).toEqual([]);
    expect(server.stateFor(1).decisions.map((x) => x.kind)).toEqual(["turn"]);
    server.close();
  });

  it("a missed bid is $0, a missed runoff bid adds $0, a missed seller decision accepts", () => {
    const { server, clock } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => findOpen(server, "deliveryBid") !== undefined);
    const bidders = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
    expect(bidders.length).toBe(2);
    clock.advance(AGENT_MS); // every bidder misses
    for (const b of bidders) {
      const own = server.eventsFor(b.seat, 0).events;
      expect(own).toContainEqual(
        expect.objectContaining({
          type: "bidEscrowed",
          player: b.seat,
          round: "initial",
          amount: 0,
        }),
      );
    }
    const reveal = server.eventsFor(0, 0).events.find((e) => e.type === "bidsRevealed");
    assert(reveal?.type === "bidsRevealed", "the bids were revealed");
    expect(reveal.bids.map((b) => b.amount)).toEqual([0, 0]);
    // Tied at $0: the runoff, then missed too.
    expect(allOpen(server).filter((o) => o.decision.kind === "runoffBid").length).toBe(2);
    clock.advance(AGENT_MS);
    const runoff = server.eventsFor(0, 0).events.find((e) => e.type === "runoffRevealed");
    assert(runoff?.type === "runoffRevealed", "the runoff was revealed");
    expect(runoff.bids.map((b) => b.amount)).toEqual([0, 0]);
    const seller = findOpen(server, "sellerDecision");
    assert(seller, "the seller decides");
    clock.advance(AGENT_MS);
    const settled = server.eventsFor(0, 0).events.find((e) => e.type === "deliverySettled");
    assert(settled?.type === "deliverySettled" && settled.action === "accept", "accepted");
    // Still tied: the earliest tied bidder after the seller wins (R-AUC-4).
    expect(settled.winner).toBe((seller.seat + 1) % 3);
    server.close();
  });
});

describe("obligation 5: deadlines", () => {
  it("every agent decision has a deadline of now + agentMs; the human has none by default", () => {
    const { server, clock } = createServer(setup({ kinds: ["human", "agent", "agent"] }));
    const human = ownDecision(server, 0);
    expect(human?.deadline).toBeNull();
    clock.advance(10 * AGENT_MS);
    // The game waits for its human.
    expect(resolutionLogOf(server)).toEqual([]);
    expect(ownDecision(server, 0)?.id).toBe(human?.id);
    const now = clock.now();
    server.submit(0, human?.id, { kind: "endTurn" });
    expect(ownDecision(server, 1)?.deadline).toBe(new Date(now + AGENT_MS).toISOString());
    server.close();
  });

  it("an optional human deadline applies the same defaults", () => {
    const { server, clock } = createServer(
      setup({ kinds: ["human", "agent", "agent"], deadlines: { humanMs: 5000 } }),
    );
    const now = clock.now();
    expect(ownDecision(server, 0)?.deadline).toBe(new Date(now + 5000).toISOString());
    clock.advance(5000);
    expect(resolutionLogOf(server)).toMatchObject([{ by: "timeout", choice: { kind: "endTurn" } }]);
    server.close();
  });

  it("on boot every open deadline is re-armed from the table, unchanged", () => {
    const { server, clock, path } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    clock.advance(AGENT_MS / 2);
    server.close();
    const reopened = GameServer.open(path, { clock });
    // Not reset to now + agentMs: the persisted deadline.
    expect(ownDecision(reopened, 0)?.deadline).toBe(d.deadline);
    clock.advance(AGENT_MS / 2 - 1);
    expect(resolutionLogOf(reopened)).toEqual([]);
    clock.advance(1);
    expect(resolutionLogOf(reopened)).toMatchObject([{ decisionId: d.id, by: "timeout" }]);
    reopened.close();
  });

  it("a deadline that passed while the server was down fires at once on boot", () => {
    const { server, clock, path } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    server.close();
    clock.advance(AGENT_MS * 3); // down for a long time: no timers ran
    const reopened = GameServer.open(path, { clock });
    expect(resolutionLogOf(reopened)).toMatchObject([{ decisionId: d.id, by: "timeout" }]);
    // The next decision got a fresh deadline from the boot time.
    expect(ownDecision(reopened, 1)?.deadline).toBe(new Date(clock.now() + AGENT_MS).toISOString());
    reopened.close();
  });

  it("several overdue decisions all fire at boot (a delivery auction's bids)", () => {
    const { server, clock, path } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => findOpen(server, "deliveryBid") !== undefined);
    const n = resolutionLogOf(server).length;
    server.close();
    clock.advance(AGENT_MS);
    const reopened = GameServer.open(path, { clock });
    const timedOut = resolutionLogOf(reopened, n);
    // The missed bids, then the round's close: its window ended while the server was down.
    expect(timedOut.map((r) => [r.choice.kind, r.by])).toEqual([
      ["deliveryBid", "timeout"],
      ["deliveryBid", "timeout"],
      ["roundClose", "timeout"],
    ]);
    reopened.close();
  });

  it("a round's missed bids time out before its close, whatever order the clock fires tied timers", () => {
    for (const ties of ["scheduled", "reversed"] as const) {
      const lines: string[] = [];
      const clock = new ManualClock(undefined, { ties });
      const { server } = createServer(setup(), {
        clock,
        logger: createLogger({ level: "warn", write: (l) => lines.push(l) }),
      });
      playUntil(server, new Rng(3), () => findOpen(server, "deliveryBid") !== undefined);
      const t0 = clock.now();
      const woken = [0, 0, 0];
      for (const seat of [0, 1, 2])
        server.subscribe(seat, () => (woken[seat] = (woken[seat] ?? 0) + 1));
      const n = resolutionLogOf(server).length;
      clock.advanceTo(t0 + WINDOW_MS);
      // Both bids, then the close, at the window end, in one batch: no failed timeout, no retry.
      expect(resolutionLogOf(server, n).map((r) => [r.choice.kind, r.by, r.at])).toEqual([
        ["deliveryBid", "timeout", t0 + WINDOW_MS],
        ["deliveryBid", "timeout", t0 + WINDOW_MS],
        ["roundClose", "timeout", t0 + WINDOW_MS],
      ]);
      expect(lines.filter((l) => l.includes("deadline timeout failed"))).toEqual([]);
      expect(woken).toEqual([1, 1, 1]);
      server.close();
    }
  });

  it("a bid whose timeout failed is timed out by its round's close, which is not late", () => {
    const clock = new ManualClock();
    let failing: number | null = null;
    const { server } = createServer(setup(), {
      clock,
      faults: {
        apply: (stage, id) => {
          if (stage === "decision" && id === failing) {
            failing = null;
            throw new Error("injected transient fault");
          }
        },
      },
    });
    playUntil(server, new Rng(3), () => findOpen(server, "deliveryBid") !== undefined);
    const t0 = clock.now();
    const [first] = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
    assert(first, "a bid");
    failing = first.decision.id;
    const n = resolutionLogOf(server).length;
    clock.advanceTo(t0 + WINDOW_MS);
    const log = resolutionLogOf(server, n);
    expect(log.map((r) => [r.choice.kind, r.at])).toEqual([
      ["deliveryBid", t0 + WINDOW_MS],
      ["deliveryBid", t0 + WINDOW_MS],
      ["roundClose", t0 + WINDOW_MS],
    ]);
    expect(log.map((r) => r.decisionId).includes(first.decision.id)).toBe(true);
    // Its retry timer finds it resolved and does nothing.
    clock.advance(5_000);
    expect(resolutionLogOf(server, n)).toHaveLength(3);
    server.close();
  });

  it("a restart mid-round keeps the round's window end, the human's bid included", () => {
    const { server, clock, path } = createServer(setup({ kinds: ["agent", "human", "agent"] }));
    playUntil(server, new Rng(3), () =>
      allOpen(server).some((o) => o.seat === 1 && o.decision.kind === "deliveryBid"),
    );
    const t0 = clock.now();
    const closesAt = new Date(t0 + WINDOW_MS).toISOString();
    // The human has no deadline but in a sealed round: there, the round's (R-AUC-7).
    expect(ownDecision(server, 1)?.deadline).toBe(closesAt);
    const [bid] = allOpen(server).filter((o) => o.seat !== 1);
    assert(bid, "an agent bidder");
    server.submit(bid.seat, bid.decision.id, { kind: "deliveryBid", amount: 0 });
    const n = resolutionLogOf(server).length;
    server.close();
    clock.advance(WINDOW_MS / 2);
    const reopened = GameServer.open(path, { clock });
    for (const { seat } of reopened.seatList()) {
      expect(reopened.stateFor(seat).view.delivery?.closesAt).toBe(closesAt);
    }
    expect(ownDecision(reopened, 1)?.deadline).toBe(closesAt);
    clock.advanceTo(t0 + WINDOW_MS - 1);
    expect(resolutionLogOf(reopened, n)).toEqual([]);
    clock.advanceTo(t0 + WINDOW_MS);
    expect(resolutionLogOf(reopened, n).map((r) => [r.choice.kind, r.by])).toEqual([
      ["deliveryBid", "timeout"],
      ["roundClose", "timeout"],
    ]);
    reopened.close();
  });

  it("never stuck: with every player silent, timeouts keep the game moving, every decision has a deadline", () => {
    const { server, clock } = createServer(setup({ players: 4 }));
    let last = 0;
    for (let i = 0; i < 60; i++) {
      for (const { decision } of allOpen(server)) expect(decision.deadline).not.toBeNull();
      const next = clock.nextAt();
      assert(next !== null, "a deadline is always armed");
      clock.advanceTo(next);
      const n = resolutionLogOf(server).length;
      expect(n).toBeGreaterThan(last);
      last = n;
    }
    expect(resolutionLogOf(server).every((r) => r.by === "timeout")).toBe(true);
    server.close();
  });

  it("never stuck: random players who sometimes go silent always finish the game", () => {
    for (const seed of [1, 2, 3]) {
      const { server, clock } = createServer(setup({ seed: seed * 1_000_003 }));
      const rng = new Rng(seed);
      for (let i = 0; i < 5000 && server.phase !== "finished"; i++) {
        if (rng.chance(30)) {
          const next = clock.nextAt();
          assert(next !== null, "a deadline is armed while the game runs");
          clock.advanceTo(next);
        } else {
          randomStep(server, rng);
        }
      }
      expect(server.phase).toBe("finished");
      expect(server.stateFor(0).scores?.ranking.length).toBe(3);
      expect(clock.pending()).toBe(0);
      server.close();
    }
  });
});

describe("obligation 6: replies are idempotent", () => {
  it("any resubmission after resolution returns the stored resolution, never rejected", () => {
    const { server } = createServer();
    const rng = new Rng(8);
    const sent: { seat: number; id: number; choice: unknown }[] = [];
    for (let i = 0; i < 40; i++) {
      const open = allOpen(server);
      const pick = rng.pick(open);
      const choice = chooseFromState(server, pick.seat, pick.decision, rng);
      expect(server.submit(pick.seat, pick.decision.id, choice).status).toBe("accepted");
      sent.push({ seat: pick.seat, id: pick.decision.id, choice });
    }
    const log = resolutionLogOf(server);
    for (const s of sent) {
      const stored = log.find((r) => r.decisionId === s.id);
      for (const again of [s.choice, { kind: "endTurn" }, { kind: "garbage" }]) {
        expect(server.submit(s.seat, s.id, again)).toEqual({
          status: "already_resolved",
          resolution: { choice: stored?.choice, by: "player" },
        });
      }
    }
    expect(resolutionLogOf(server)).toEqual(log);
    server.close();
  });
});

describe("obligation 14 (server side): the server never relies on the client", () => {
  it("a restarted client that sends a different choice for an answered id gets the stored one", () => {
    const { server } = createServer();
    const d = ownDecision(server, 0);
    assert(d, "seat 0 opens the game");
    server.submit(0, d.id, { kind: "takeLoan", count: 1 });
    // After a "crash" the model chooses differently for the same requestId.
    expect(server.submit(0, d.id, { kind: "endTurn" })).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "takeLoan", count: 1 }, by: "player" },
    });
    server.close();
  });
});

describe("obligation 15: out-of-turn decisions block the active player", () => {
  it("while a returnPlacement, seizure or bankPlacement is open, the active player has no turn decision", () => {
    let seen = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { server } = createServer(setup({ seed: seed * 7919 }));
      const rng = new Rng(seed);
      while (server.phase !== "finished") {
        const open = allOpen(server);
        const outOfTurn = open.filter((o) =>
          ["returnPlacement", "seizure", "bankPlacement"].includes(o.decision.kind),
        );
        if (outOfTurn.length > 0) {
          seen += 1;
          expect(open.filter((o) => o.decision.kind === "turn")).toEqual([]);
        }
        randomStep(server, rng);
      }
      server.close();
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("authentication", () => {
  it("maps each token to its seat, stores only hashes, and refuses anything else", async () => {
    const { server, path } = createServer();
    for (const s of [0, 1, 2])
      expect(server.authenticate(`seat-${s}-token-abcdefghijklmnop`)).toBe(s);
    for (const bad of ["", "seat-0-token", "x".repeat(10_000), null, 5, undefined, {}]) {
      expect(server.authenticate(bad)).toBeNull();
    }
    server.close();
    const { readFileSync, readdirSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    for (const f of readdirSync(dirname(path))) {
      const bytes = readFileSync(join(dirname(path), f)).toString("latin1");
      expect(bytes).not.toContain("abcdefghijklmnop");
    }
  });

  it("refuses bad setups without quoting the seed", () => {
    const bad = setup();
    expect(() =>
      GameServer.create(":memory:", { ...bad, config: { ...bad.config, seed: 1.5 } }),
    ).toThrow(/invalid game config/);
    try {
      GameServer.create(":memory:", { ...bad, config: { ...bad.config, players: 7 as 3 } });
    } catch (error) {
      expect(String(error)).not.toContain(String(bad.config.seed));
    }
    const dup = setup();
    const seat1 = dup.seats[1];
    assert(seat1, "seat 1");
    seat1.token = dup.seats[0]?.token ?? "";
    expect(() => GameServer.create(":memory:", dup)).toThrow(/distinct/);
    expect(() =>
      GameServer.create(":memory:", { ...bad, deadlines: { agentMs: 0, humanMs: null } }),
    ).toThrow(/agentMs/);
    expect(() => GameServer.create(":memory:", { ...bad, seats: bad.seats.slice(0, 2) })).toThrow(
      /one seat per player/,
    );
  });

  it("refuses to create over an existing file, to open a missing one, and a second server on one file", () => {
    const { server, path } = createServer();
    expect(() => GameServer.create(path, setup())).toThrow(/existing/);
    expect(() => GameServer.open(`${path}.missing`)).toThrow(/no game database/);
    expect(() => GameServer.open(path)).toThrow(/locked/);
    server.close();
    GameServer.open(path).close();
  });
});

describe("events and waiting", () => {
  it("long-poll wakes on a visible event, not on events the seat cannot see", async () => {
    const { server, clock } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => findOpen(server, "deliveryBid") !== undefined);
    const t0 = clock.now();
    const bids = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
    const [first, second] = bids;
    assert(first && second, "two bidders");
    assert(bids.length === 2, "two bidders (3 players)");
    // `second` waits; `first` bids: nothing `second` may see (R-AUC-7), so no wake.
    const hw = server.stateFor(second.seat).seq;
    let woke = false;
    const waiting = server.waitForEvents(second.seat, hw, 10_000).then((p) => {
      woke = true;
      return p;
    });
    server.submit(first.seat, first.decision.id, { kind: "deliveryBid", amount: 0 });
    await new Promise((r) => setImmediate(r));
    expect(woke).toBe(false);
    clock.advance(10_000);
    expect(await waiting).toEqual({ events: [], seq: hw, more: false });
    // `first` waits; `second`'s bid, the last, closes nothing (R-AUC-7): no wake. The round's
    // close at its window end does, with the reveal.
    let early = false;
    const waking = server
      .waitForEvents(first.seat, server.stateFor(first.seat).seq, WINDOW_MS)
      .then((p) => {
        early = p.events.length === 0 || clock.now() < t0 + WINDOW_MS;
        return p;
      });
    server.submit(second.seat, second.decision.id, { kind: "deliveryBid", amount: 0 });
    await new Promise((r) => setImmediate(r));
    clock.advanceTo(t0 + WINDOW_MS);
    const page = await waking;
    expect(early).toBe(false);
    expect(page.events.slice(0, 2).map((e) => e.type)).toEqual([
      "decisionResolved",
      "bidsRevealed",
    ]);
    expect(page.events.every((e: GameEvent) => e.visibility.to === "all")).toBe(true);
    // Timeout: resolves empty with the high-water mark.
    const quiet = server.waitForEvents(first.seat, server.stateFor(first.seat).seq, 1000);
    clock.advance(1000);
    expect(await quiet).toEqual({ events: [], seq: server.stateFor(first.seat).seq, more: false });
    // Close ends waits.
    const ending = server.waitForEvents(first.seat, server.stateFor(first.seat).seq, 60_000);
    server.close();
    expect((await ending).events).toEqual([]);
  });

  it("pages are bounded and continue from seq", () => {
    const { server } = createServer();
    playToEnd(server, new Rng(2));
    const all = allEvents(server, 1);
    const first = server.eventsFor(1, 0, 10);
    expect(first.events.length).toBe(10);
    expect(first.more).toBe(true);
    expect(first.seq).toBe(first.events.at(-1)?.seq);
    const end = server.eventsFor(1, all.at(-1)?.seq ?? 0);
    expect(end).toEqual({ events: [], seq: server.stateFor(1).seq, more: false });
    expect(all.at(-1)?.type).toBe("gameFinished");
    server.close();
  });
});

describe("obligation 7: escrow, as seen over the API", () => {
  it("an accepted bid leaves the hand at once; the runoff is validated against what is left", () => {
    const { server, clock } = createServer();
    const rng = new Rng(3);
    playUntil(server, rng, () => {
      const b = findOpen(server, "deliveryBid");
      return b !== undefined && server.stateFor(b.seat).view.you.cash >= 2;
    });
    const bids = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
    const [a, b] = bids;
    assert(a && b, "two bidders");
    const cashA = server.stateFor(a.seat).view.you.cash;
    const amount = Math.min(cashA, 3);
    server.submit(a.seat, a.decision.id, { kind: "deliveryBid", amount });
    const you = server.stateFor(a.seat).view.you;
    expect(you.cash).toBe(cashA - amount);
    expect(you.delivery).toMatchObject({ bid: amount, escrow: amount });
    // The other bidder ties, so both run off; the runoff may not exceed the remaining hand.
    const cashB = server.stateFor(b.seat).view.you.cash;
    assert(cashB >= amount, "the second bidder can tie");
    server.submit(b.seat, b.decision.id, { kind: "deliveryBid", amount });
    clock.advance(WINDOW_MS); // the round's fixed close
    const runoff = server.stateFor(a.seat).decisions.find((d) => d.kind === "runoffBid");
    assert(runoff, "a runoff for the first bidder");
    const left = server.stateFor(a.seat).view.you.cash;
    const reply = server.submit(a.seat, runoff.id, { kind: "runoffBid", amount: left + 1 + 20 });
    expect(reply.status).toBe("rejected");
    expect(server.submit(a.seat, runoff.id, { kind: "runoffBid", amount: left }).status).toBe(
      "accepted",
    );
    expect(server.stateFor(a.seat).view.you.cash).toBe(0);
    server.close();
  });
});
