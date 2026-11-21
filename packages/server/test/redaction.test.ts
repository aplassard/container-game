// Redaction end to end over `stateFor` / `eventsFor` (specs/README.md obligations 8 and 16,
// R-AUC-7, R-RULE-13): sealed bid amounts and whether a bid timed out are invisible to everyone but
// the bidder until the round closes, checked as non-interference between two otherwise identical
// games; the seed and the PRNG state never appear in anything the server returns or logs.

import { createGame, type GameState, resolve } from "@container/engine";
import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/clock.js";
import { GameServer, resolutionLogOf } from "../src/game-server.js";
import { createLogger } from "../src/log.js";
import {
  allOpen,
  assert,
  chooseFromState,
  Rng,
  randomStep,
  SECRET_SEED,
  setup,
  tempDb,
  tokenFor,
  WINDOW_MS,
} from "./helpers.js";

const KINDS = ["human", "agent", "agent"] as const;

/** Everything `seat` can read, with commit times removed (compared separately below). */
function observed(server: GameServer, seat: number): string {
  const { gameId: _, ...state } = server.stateFor(seat);
  const events = server.eventsFor(seat, 0).events.map(({ at: _at, ...e }) => e);
  return JSON.stringify({ state, events });
}

/**
 * A game (human seat 0 without a deadline, agents 1 and 2) played by a fixed random client until a
 * delivery auction opens in which the human and one agent bid. Deterministic, so two calls give
 * two identical games.
 */
function auctionGame(): { server: GameServer; clock: ManualClock; agent: number; seller: number } {
  for (let attempt = 1; attempt < 50; attempt++) {
    const clock = new ManualClock();
    const server = GameServer.create(
      tempDb(),
      setup({ kinds: [...KINDS], seed: SECRET_SEED + attempt }),
      { clock },
    );
    const rng = new Rng(attempt);
    while (server.phase !== "finished") {
      const bids = allOpen(server).filter((o) => o.decision.kind === "deliveryBid");
      if (bids.length > 0) {
        const agent = bids.find((b) => b.seat !== 0);
        const seller = server.stateFor(0).view.delivery?.seller;
        if (bids.some((b) => b.seat === 0) && agent && seller !== undefined) {
          if (server.stateFor(agent.seat).view.you.cash >= 2) {
            return { server, clock, agent: agent.seat, seller };
          }
        }
      }
      randomStep(server, rng);
    }
    server.close();
  }
  throw new Error("no suitable auction found");
}

function decisionOf(server: GameServer, seat: number, kind: string) {
  const d = server.stateFor(seat).decisions.find((x) => x.kind === kind);
  assert(d, `seat ${seat} has an open ${kind}`);
  return d;
}

describe("obligation 8: sealed bids over the API", () => {
  it("the bid amount, and whether the bid timed out, are invisible to the others until the round's fixed close", () => {
    // Three worlds that differ only in the agent's sealed bid: $0, $2, or a missed deadline ($0).
    // The human bids $0 at once in each; the round closes at its window end in each.
    const worlds = ["zero", "two", "timeout"].map((how) => {
      const w = auctionGame();
      const t0 = w.clock.now();
      const h = decisionOf(w.server, 0, "deliveryBid");
      expect(w.server.submit(0, h.id, { kind: "deliveryBid", amount: 0 }).status).toBe("accepted");
      const d = decisionOf(w.server, w.agent, "deliveryBid");
      w.clock.advanceTo(t0 + WINDOW_MS - 1);
      if (how !== "timeout") {
        const amount = how === "two" ? 2 : 0;
        expect(w.server.submit(w.agent, d.id, { kind: "deliveryBid", amount }).status).toBe(
          "accepted",
        );
      }
      return { ...w, t0, bid: d.id };
    });
    const [zero, two, timedOut] = worlds;
    assert(zero && two && timedOut, "three worlds");
    // Just before the close: the human (the other bidder, its bid in) and the seller see the
    // same in all three.
    const others = [0, 1, 2].filter((s) => s !== zero.agent);
    for (const seat of others) {
      expect(observed(two.server, seat)).toBe(observed(zero.server, seat));
      expect(observed(timedOut.server, seat)).toBe(observed(zero.server, seat));
      // (Commit times are left out: see the timing note in docs/API.md.)
    }
    // Not vacuous: the bidder itself sees its own amount.
    expect(observed(two.server, zero.agent)).not.toBe(observed(zero.server, zero.agent));
    // The window ends: the timeout, then the close, in every world.
    for (const w of worlds) w.clock.advanceTo(w.t0 + WINDOW_MS);
    expect(resolutionLogOf(timedOut.server).at(-2)).toMatchObject({
      decisionId: timedOut.bid,
      by: "timeout",
    });
    // Only the owner learns `by: timeout`, from its own resubmission.
    expect(
      timedOut.server.submit(timedOut.agent, timedOut.bid, { kind: "deliveryBid", amount: 1 }),
    ).toMatchObject({ status: "already_resolved", resolution: { by: "timeout" } });
    for (const seat of others) {
      expect(timedOut.server.submit(seat, timedOut.bid, {})).toEqual({ status: "not_owner" });
    }
    // In "zero" and "timeout" the round closed on a tie and the runoff opened; the reveal shows
    // the amounts, so "two" differs (and must); a timeout and a $0 bid never differ.
    expect(observed(two.server, 0)).not.toBe(observed(zero.server, 0));
    for (const seat of others) {
      expect(observed(timedOut.server, seat)).toBe(observed(zero.server, seat));
    }

    // Runoff between the human and the agent: again a sealed round, with its own window.
    const [r0, r1] = [zero, timedOut];
    for (const w of [r0, r1]) {
      const h = decisionOf(w.server, 0, "runoffBid");
      expect(w.server.submit(0, h.id, { kind: "runoffBid", amount: 0 }).status).toBe("accepted");
    }
    const a0 = decisionOf(r0.server, r0.agent, "runoffBid");
    expect(r0.server.submit(r0.agent, a0.id, { kind: "runoffBid", amount: 1 }).status).toBe(
      "accepted",
    );
    const a1 = decisionOf(r1.server, r1.agent, "runoffBid");
    expect(r1.server.submit(r1.agent, a1.id, { kind: "runoffBid", amount: 0 }).status).toBe(
      "accepted",
    );
    for (const seat of others) {
      expect(observed(r1.server, seat)).toBe(observed(r0.server, seat));
    }
    // A runoff timeout looks the same as a $0 runoff bid to the others, the close included.
    const third = auctionGame();
    const t3 = third.clock.now();
    third.server.submit(0, decisionOf(third.server, 0, "deliveryBid").id, {
      kind: "deliveryBid",
      amount: 0,
    });
    third.clock.advanceTo(t3 + WINDOW_MS); // the agent's bid times out; the round closes
    third.server.submit(0, decisionOf(third.server, 0, "runoffBid").id, {
      kind: "runoffBid",
      amount: 0,
    });
    for (const seat of others) {
      expect(observed(third.server, seat)).toBe(observed(r1.server, seat));
    }
    for (const w of [r0, r1]) w.clock.advanceTo(w.t0 + 2 * WINDOW_MS);
    third.clock.advanceTo(t3 + 2 * WINDOW_MS); // and its runoff bid
    expect(resolutionLogOf(third.server).filter((r) => r.by === "timeout").length).toBe(4);
    for (const seat of others) {
      expect(observed(third.server, seat)).toBe(observed(r1.server, seat));
    }
    // The runoff's close tells the two runoff worlds apart: it reveals the amounts.
    expect(observed(r1.server, 0)).not.toBe(observed(r0.server, 0));
    for (const w of [...worlds, third]) w.server.close();
  });
});

describe("obligation 16: the seed and the PRNG state are never output", () => {
  it("no state, event, submission reply or log line of a whole game contains them (and no seq counts hidden events)", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", write: (l) => lines.push(l) });
    const clock = new ManualClock();
    const s = setup({ seed: SECRET_SEED });
    for (const seat of s.seats) logger.addSecret(seat.token);
    const server = GameServer.create(tempDb(), s, { clock, logger });
    const outputs: string[] = [];
    const rng = new Rng(77);
    const secrets = new Set<number>();
    const lastSeen: number[] = [];
    let shadow: GameState = createGame(s.config);
    secrets.add(shadow.prng);
    while (server.phase !== "finished") {
      for (const { seat } of server.seatList()) {
        outputs.push(JSON.stringify(server.stateFor(seat)));
        // No hidden-event counts: a seat's seq is the seq of the last event it can see.
        const page = server.eventsFor(seat, lastSeen[seat] ?? 0);
        lastSeen[seat] = page.events.at(-1)?.seq ?? lastSeen[seat] ?? 0;
        expect(page.seq).toBe(lastSeen[seat]);
        expect(server.stateFor(seat).seq).toBe(lastSeen[seat]);
      }
      const open = allOpen(server);
      const pick = rng.pick(open);
      if (rng.chance(15)) {
        const next = clock.nextAt();
        if (next !== null) clock.advanceTo(next);
      } else {
        const choice = chooseFromState(server, pick.seat, pick.decision, rng);
        const reply = server.submit(pick.seat, pick.decision.id, choice);
        if (reply.status === "accepted") {
          const visible = server.eventsFor(pick.seat, reply.seq - 1).events[0];
          expect(visible?.seq).toBe(reply.seq);
          expect(server.eventsFor(pick.seat, reply.seq).events).toEqual([]);
        }
        outputs.push(JSON.stringify(reply));
        outputs.push(JSON.stringify(server.submit(pick.seat, pick.decision.id, choice)));
        outputs.push(JSON.stringify(server.submit(pick.seat, pick.decision.id, { kind: "x" })));
        outputs.push(JSON.stringify(server.submit((pick.seat + 1) % 3, pick.decision.id, {})));
      }
    }
    for (const r of resolutionLogOf(server)) {
      shadow = resolve(shadow, r.decisionId, r.choice, r.by).state;
      secrets.add(shadow.prng);
    }
    for (const { seat } of server.seatList()) {
      outputs.push(JSON.stringify(server.stateFor(seat)));
      outputs.push(JSON.stringify(server.eventsFor(seat, 0)));
      outputs.push(JSON.stringify(server.seatList()), server.id);
    }
    server.close();
    const all = [...outputs, ...lines].join("\n");
    expect(lines.length).toBeGreaterThan(0);
    expect(all).not.toMatch(new RegExp(`\\b${SECRET_SEED}\\b`));
    for (const p of secrets) expect(all).not.toMatch(new RegExp(`\\b${p}\\b`));
    expect(all).not.toMatch(/"seed"|"prng"/);
    for (const seat of s.seats) expect(all).not.toContain(tokenFor(seat.seat));
  });
});

describe("logger", () => {
  it("redacts secret-looking fields and registered secrets, and keeps the rest", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "info", write: (l) => lines.push(l) });
    log.addSecret("supersecrettoken123");
    log.addSecret("short");
    log.debug("hidden");
    log.info("auth with supersecrettoken123 failed", {
      token: "supersecrettoken123",
      seed: 42,
      prng: 7,
      choice: "endTurn",
      bidAmount: 5,
      cash: 3,
      reason: "you have $3",
      decision: 12,
      note: "x supersecrettoken123 y",
      short: "short",
    });
    expect(lines.length).toBe(1);
    const line = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      level: "info",
      msg: "auth with [redacted] failed",
      token: "[redacted]",
      seed: "[redacted]",
      prng: "[redacted]",
      choice: "[redacted]",
      bidAmount: "[redacted]",
      cash: "[redacted]",
      reason: "[redacted]",
      decision: 12,
      note: "x [redacted] y",
      short: "short",
    });
  });

  it("is silent by default in the server", () => {
    const writes: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      const server = GameServer.create(tempDb(), setup(), { clock: new ManualClock() });
      server.close();
    } finally {
      process.stderr.write = original;
    }
    expect(writes).toEqual([]);
  });
});
