// The ActionSubmit adversary as a property test (specs/ActionSubmit.tla; obligations 1-6, 13, 15):
// random games played by random clients from `stateFor` only, under a random interleaving of
// fresh submissions, duplicated / reordered / delayed / stale / forged / illegal submissions,
// deadline timeouts, clean restarts and crashes inside or after the transaction.
//
// At every step: the resolution log names each decision at most once; the server's state equals a
// pure-engine replay of the log (every seat's view matches `viewFor` of the replay); the replay
// keeps `checkInvariants`; every open agent decision has a deadline. Afterwards the game is driven
// to the end with timeouts in the mix: it always reaches "finished" (never stuck).

import {
  type Choice,
  checkInvariants,
  createGame,
  type GameState,
  gameEndReason,
  type PlayerCount,
  resolve,
  viewFor,
} from "@container/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/clock.js";
import { type ApplyStage, GameServer, resolutionLogOf } from "../src/game-server.js";
import type { SeatKind } from "../src/types.js";
import { allOpen, chooseFromState, Rng, setup, tempDb } from "./helpers.js";

const OPS = [
  "submit",
  "submit",
  "submit",
  "submit",
  "duplicate",
  "different",
  "stale",
  "forge",
  "illegal",
  "delay",
  "deliver",
  "timeout",
  "restart",
  "crash",
] as const;
type Op = (typeof OPS)[number];

const STAGES: ApplyStage[] = [
  "decision",
  "resolution",
  "events",
  "opened",
  "beforeCommit",
  "afterCommit",
];

interface Sent {
  seat: number;
  id: number;
  choice: Choice;
}

class Harness {
  readonly clock = new ManualClock();
  readonly path = tempDb();
  server: GameServer;
  shadow: GameState;
  private applied = 0;
  private stage: ApplyStage | null = null;
  readonly sent: Sent[] = [];
  readonly delayed: Sent[] = [];
  readonly kinds: SeatKind[];

  constructor(
    readonly players: PlayerCount,
    seed: number,
    readonly rng: Rng,
  ) {
    const kinds: SeatKind[] = Array.from({ length: players }, () => "agent");
    if (rng.chance(50)) kinds[0] = "human";
    this.kinds = kinds;
    const s = setup({ players, seed, kinds, deadlines: { humanMs: 200_000 } });
    this.server = GameServer.create(this.path, s, this.options());
    this.shadow = createGame(s.config);
  }

  private options() {
    return {
      clock: this.clock,
      faults: {
        apply: (s: ApplyStage) => {
          if (s === this.stage) throw new Error(`injected crash at ${s}`);
        },
      },
    };
  }

  reopen(): void {
    this.server.close();
    this.server = GameServer.open(this.path, this.options());
  }

  /** The step checks. */
  check(): void {
    const fresh = resolutionLogOf(this.server, this.applied);
    for (const r of fresh) {
      this.shadow = resolve(this.shadow, r.decisionId, r.choice, r.by).state;
      checkInvariants(this.shadow);
      this.applied = r.n;
    }
    const ids = resolutionLogOf(this.server).map((r) => r.decisionId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { seat } of this.server.seatList()) {
      const state = this.server.stateFor(seat);
      // The server fills in the open round's close time (R-AUC-7), the same for every seat.
      const closesAt = this.server.stateFor(0).view.delivery?.closesAt ?? null;
      expect(state.view).toEqual(viewFor(this.shadow, seat, () => closesAt));
      for (const d of state.decisions) {
        if (this.kinds[seat] === "agent") expect(d.deadline).not.toBeNull();
        // A sealed round's bids, the human's included, close with the round.
        if (d.kind === "deliveryBid" || d.kind === "runoffBid") expect(d.deadline).toBe(closesAt);
      }
      if (this.shadow.delivery?.closeDecision != null) expect(closesAt).not.toBeNull();
    }
  }

  freshChoice(): Sent | null {
    const open = allOpen(this.server);
    if (open.length === 0) return null;
    const pick = this.rng.pick(open);
    return {
      seat: pick.seat,
      id: pick.decision.id,
      choice: chooseFromState(this.server, pick.seat, pick.decision, this.rng),
    };
  }

  /** Delivers a submission; any outcome but a lost or doubled resolution is allowed. */
  deliver(s: Sent): void {
    const before = resolutionLogOf(this.server).length;
    const result = this.server.submit(s.seat, s.id, s.choice);
    const after = resolutionLogOf(this.server);
    if (result.status === "accepted") {
      expect(after.length).toBe(before + 1);
      expect(after.at(-1)).toMatchObject({ decisionId: s.id, by: "player" });
      this.sent.push(s);
    } else {
      expect(after.length).toBe(before);
    }
    if (result.status === "already_resolved") {
      const stored = after.find((r) => r.decisionId === s.id);
      expect(result.resolution).toEqual({ choice: stored?.choice, by: stored?.by });
    }
    if (result.status === "rejected") {
      // Only while the decision is open (NoRejectAfterResolve).
      expect(after.some((r) => r.decisionId === s.id)).toBe(false);
    }
  }

  run(op: Op): void {
    const { rng, server } = this;
    switch (op) {
      case "submit": {
        const s = this.freshChoice();
        if (s) {
          const result = server.submit(s.seat, s.id, s.choice);
          expect(result.status).toBe("accepted");
          this.sent.push(s);
        }
        return;
      }
      case "duplicate":
      case "different": {
        if (this.sent.length === 0) return;
        const s = rng.pick(this.sent);
        const choice: Choice = op === "duplicate" ? s.choice : { kind: "endTurn" };
        const result = server.submit(s.seat, s.id, choice);
        const stored = resolutionLogOf(server).find((r) => r.decisionId === s.id);
        expect(result).toEqual({
          status: "already_resolved",
          resolution: { choice: stored?.choice, by: stored?.by },
        });
        return;
      }
      case "stale":
      case "forge": {
        const target =
          op === "stale" ? (this.sent.length ? rng.pick(this.sent) : null) : this.freshChoice();
        if (!target) return;
        const others = server.seatList().filter((x) => x.seat !== target.seat);
        const by = rng.pick(others).seat;
        const before = resolutionLogOf(server).length;
        expect(server.submit(by, target.id, target.choice)).toEqual({ status: "not_owner" });
        expect(server.submit(by, 1_000_000 + rng.int(1000), target.choice)).toEqual({
          status: "not_owner",
        });
        expect(resolutionLogOf(server).length).toBe(before);
        return;
      }
      case "illegal": {
        const s = this.freshChoice();
        if (!s) return;
        const garbage = rng.pick<unknown>([
          { kind: "takeLoan", count: 9 },
          { kind: "deliveryBid", amount: -1 },
          { kind: "nope" },
          [],
          "endTurn",
          null,
        ]);
        const result = server.submit(s.seat, s.id, garbage);
        expect(result.status).toBe("rejected");
        expect(allOpen(server).some((o) => o.decision.id === s.id)).toBe(true);
        return;
      }
      case "delay": {
        const s = this.freshChoice();
        if (s) this.delayed.push(s);
        return;
      }
      case "deliver": {
        if (this.delayed.length === 0) return;
        const s = this.delayed.splice(rng.int(this.delayed.length), 1)[0];
        if (s) this.deliver(s);
        return;
      }
      case "timeout": {
        const next = this.clock.nextAt();
        if (next !== null) this.clock.advanceTo(next);
        return;
      }
      case "restart":
        this.reopen();
        return;
      case "crash": {
        const s = this.freshChoice();
        if (!s) return;
        const at = rng.pick(STAGES);
        this.stage = at;
        expect(() => server.submit(s.seat, s.id, s.choice)).toThrow(/injected/);
        this.stage = null;
        this.reopen();
        // The client retries after the restart.
        const retry = this.server.submit(s.seat, s.id, s.choice);
        expect(retry.status).toBe(at === "afterCommit" ? "already_resolved" : "accepted");
        this.sent.push(s);
        return;
      }
    }
  }
}

/** One adversarial game; returns whether it ended by a dead economy (R-RULE-36). */
function runCase(players: PlayerCount, seed: number, driverSeed: number, ops: Op[]): boolean {
  const h = new Harness(players, seed, new Rng(driverSeed));
  try {
    for (const op of ops) {
      if (h.server.phase === "finished") break;
      h.run(op);
      h.check();
    }
    // Drive to the end: the remaining clients answer only some of the time.
    for (let i = 0; i < 4000 && h.server.phase !== "finished"; i++) {
      h.run(h.rng.chance(25) ? "timeout" : "submit");
      if (i % 10 === 0) h.check();
    }
    h.check();
    const ids = resolutionLogOf(h.server).map((r) => r.decisionId);
    expect(ids.length).toBe(new Set(ids).size);
    // Never stuck: every game finishes, a dead economy included (R-RULE-36, R-RULE-37). Every
    // decision ever opened was resolved, and no deadline is left armed.
    expect(h.server.phase).toBe("finished");
    expect(allOpen(h.server)).toEqual([]);
    expect(h.clock.pending()).toBe(0);
    return gameEndReason(h.shadow) !== "supplyExhausted";
  } finally {
    h.server.close();
  }
}

describe("random interleavings (ActionSubmit adversary)", () => {
  it("each decision is resolved at most once, the state is the replay of the log, the game always finishes", async ({
    annotate,
  }) => {
    let dead = 0;
    let runs = 0;
    fc.assert(
      fc.property(
        fc.constantFrom<PlayerCount>(3, 4),
        fc.integer({ min: 1, max: 2 ** 40 }),
        fc.integer({ min: 0, max: 2 ** 31 - 1 }),
        fc.array(fc.constantFrom(...OPS), { minLength: 20, maxLength: 120 }),
        (players, seed, driverSeed, ops) => {
          runs += 1;
          if (runCase(players, seed, driverSeed, ops)) dead += 1;
        },
      ),
      {
        numRuns: 12,
        // Once a dead economy (R-RULE-36), with an earlier random player.
        examples: [[3, 517_562_980_426, 13, ["crash", "submit", "timeout", "restart"]]],
      },
    );
    // Every game finished (runCase checks it); a dead economy is rare here (R-RULE-36, R-RULE-37).
    await annotate(`${runs} games finished, ${dead} by a dead economy`);
  });

  it("obligation 13: in every turn, interest comes before the Bank auction win, which comes before any action", () => {
    const ACTIONS = new Set([
      "built",
      "produced",
      "factoryPurchased",
      "harborPurchased",
      "repriced",
      "sailed",
      "auctionStarted",
      "outbid",
    ]);
    const START = new Set(["interestPaid", "defaulted", "containersSeized", "interestForgiven"]);
    let checkedTurns = 0;
    for (const seed of [11, 12, 13, 14]) {
      const h = new Harness(3, seed * 104_729, new Rng(seed));
      while (h.server.phase !== "finished") h.run(h.rng.chance(10) ? "timeout" : "submit");
      let phase = 0; // 0 interest, 1 auctions, 2 actions
      let after = 0;
      for (;;) {
        const page = h.server.eventsFor(0, after);
        for (const e of page.events) {
          if (e.type === "turnStarted") {
            phase = 0;
            checkedTurns += 1;
          } else if (START.has(e.type)) {
            expect(phase).toBe(0);
          } else if (e.type === "auctionWon" && !e.atGameEnd) {
            expect(phase).toBeLessThanOrEqual(1);
            phase = 1;
          } else if (ACTIONS.has(e.type)) {
            phase = 2;
          }
        }
        after = page.seq;
        if (!page.more) break;
      }
      h.server.close();
    }
    expect(checkedTurns).toBeGreaterThan(50);
  });
});
