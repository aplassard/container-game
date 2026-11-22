// The properties of specs/DeliveryAuction.tla, one test each, named after the property and checked
// on every delivery auction of a fixed set of random games (3, 4 and 5 players, with and without
// loans). Each predicate is written here from the spec, independently of checkInvariants.
//
// Mapping notes: the spec's `hand`, `held`, `bank` and `supply` are cash in hand, escrow, the
// Bank cash lots and the supply ledger. The engine's supply is a signed ledger (the cash supply is
// unlimited, R-RULE-20), so the spec's `supply >= 0` has no counterpart. The spec allows one loan
// per decision; the engine allows up to the limit of 2 (R-AUC-6).

import { describe, expect, it } from "vitest";
import {
  type Choice,
  COLORS,
  type ColorCounts,
  type Decision,
  defaultChoice,
  type GameEvent,
  type GameState,
  LOAN_AMOUNT,
  resolve,
  sumCounts,
  totalCash,
  validate,
} from "../src/index.js";
import { playRandomGame } from "./driver.js";
import { sealedRoundLeaks } from "./sealed.js";

interface Traced {
  before: GameState;
  after: GameState;
  decision: Decision;
  choice: Choice;
  events: GameEvent[];
}

/** One delivery auction: the Sail that opened it and every step until (and with) settlement. */
interface Auction {
  steps: Traced[];
  settled: boolean;
  /** Index of the random game it belongs to. */
  game: number;
}

/** Index of every traced game that the step cap cut off before it finished. */
const CUT_OFF: number[] = [];

const AUCTIONS: Auction[] = (() => {
  const auctions: Auction[] = [];
  let seed = 1;
  let game = 0;
  for (const players of [3, 4, 5] as const) {
    for (const loans of [true, false]) {
      for (let i = 0; i < 3; i++, seed++, game++) {
        let current: Auction | null = null;
        const { state: last } = playRandomGame(
          { players, length: "short", seed: seed * 6271 },
          seed,
          800,
          (step) => {
            const decision = step.before.openDecisions.find((d) => d.id === step.decisionId);
            if (!decision) throw new Error("no such decision");
            const { state, events } = resolve(step.before, step.decisionId, step.choice, "player");
            const traced = {
              before: step.before,
              after: state,
              decision,
              choice: step.choice,
              events,
            };
            if (events.some((e) => e.type === "deliveryStarted")) {
              current = { steps: [], settled: false, game };
              auctions.push(current);
            }
            if (current) {
              current.steps.push(traced);
              if (events.some((e) => e.type === "deliverySettled")) {
                current.settled = true;
                current = null;
              }
            }
            return state;
          },
          { loans },
        );
        if (last.phase !== "finished") CUT_OFF.push(game);
      }
    }
  }
  return auctions;
})();

const SETTLED = AUCTIONS.filter((a) => a.settled);

/**
 * The settlement step also ends the seller's turn and starts the next one (R-RULE-6), whose
 * interest, defaults and Bank auction wins move cash and containers too. The settlements whose
 * next turn start did nothing but open a turn move compare before and after directly.
 */
function cleanSettlement(a: Auction): boolean {
  const events = settlement(a).events;
  const end = events.findIndex((e) => e.type === "turnEnded");
  return events
    .slice(end + 1)
    .every(
      (e) =>
        e.type === "turnStarted" || (e.type === "decisionOpened" && e.decision.kind === "turn"),
    );
}
const CLEAN = SETTLED.filter(cleanSettlement);
/** Every step of every auction after the opening Sail: the auction's own decisions. */
const AUCTION_STEPS = AUCTIONS.flatMap((a) => a.steps.slice(1));
/** Every state with an auction in progress. */
const AUCTION_STATES = AUCTIONS.flatMap((a) => a.steps.map((s) => s.after)).filter(
  (s) => s.delivery !== null,
);

function opening(a: Auction): Traced {
  const first = a.steps[0];
  if (!first) throw new Error("empty auction");
  return first;
}

function settlement(a: Auction): Traced {
  const last = a.steps.at(-1);
  if (!last) throw new Error("empty auction");
  return last;
}

function sellerOf(a: Auction): number {
  return opening(a).decision.player;
}

function loansTaken(steps: readonly Traced[], player: number): number {
  return steps
    .flatMap((s) => s.events)
    .reduce((n, e) => n + (e.type === "loanTaken" && e.player === player ? e.count : 0), 0);
}

const total = (b: { bid: number | null; runoffBid: number | null }): number =>
  (b.bid ?? 0) + (b.runoffBid ?? 0);

function scoringTotal(state: GameState, player: number): ColorCounts {
  const p = state.players[player];
  if (!p) throw new Error("no player");
  return p.scoringArea;
}

const AUCTION_KINDS: readonly string[] = [
  "deliveryBid",
  "runoffBid",
  "sellerDecision",
  "roundClose",
];

describe("specs/DeliveryAuction.tla properties on random games", () => {
  it("covers enough auctions: runoffs, surviving ties, buyouts and accepts", () => {
    const events = SETTLED.map((a) =>
      settlement(a).events.find((e) => e.type === "deliverySettled"),
    );
    expect(SETTLED.length).toBeGreaterThan(40);
    expect(events.some((e) => e?.type === "deliverySettled" && e.action === "buyout")).toBe(true);
    expect(events.some((e) => e?.type === "deliverySettled" && e.action === "accept")).toBe(true);
    const runoffs = SETTLED.filter((a) => a.steps.some((s) => s.decision.kind === "runoffBid"));
    expect(runoffs.length).toBeGreaterThan(3);
    expect(SETTLED.some((a) => (settlement(a).before.delivery?.finalists.length ?? 0) > 1)).toBe(
      true,
    );
  });

  it("MoneyConserved: cash only moves between hands, escrow, the supply and the Bank cash lots", () => {
    for (const step of AUCTION_STEPS) {
      expect(totalCash(step.after)).toBe(0);
      // A bid never touches bid-tile cash (a settlement also starts the next turn, which may win
      // a Bank auction: covered by SettlementCorrect on clean settlements).
      if (step.decision.kind === "sellerDecision") continue;
      expect(step.after.bank.auctions.filter((a) => a.lotKind === "container")).toEqual(
        step.before.bank.auctions.filter((a) => a.lotKind === "container"),
      );
    }
  });

  it("ContainersConserved: the seller's cargo goes, all of it, to exactly one scoring area", () => {
    expect(CLEAN.length).toBeGreaterThan(15);
    for (const a of CLEAN) {
      const seller = sellerOf(a);
      const start = opening(a).after;
      const cargo = start.players[seller]?.ship.cargo;
      if (!cargo) throw new Error("no seller");
      expect(sumCounts(cargo)).toBeGreaterThan(0);
      // Nothing moves before settlement.
      for (const step of a.steps.slice(1, -1)) {
        expect(step.after.players.map((p) => p.scoringArea)).toEqual(
          start.players.map((p) => p.scoringArea),
        );
        expect(step.after.players[seller]?.ship.cargo).toEqual(cargo);
      }
      const end = settlement(a);
      const settled = end.events.find((e) => e.type === "deliverySettled");
      if (settled?.type !== "deliverySettled") throw new Error("not settled");
      expect(end.after.players[seller]?.ship.cargo).toEqual({
        red: 0,
        yellow: 0,
        green: 0,
        blue: 0,
        white: 0,
      });
      for (const p of end.after.players) {
        const gained = COLORS.map(
          (c) => scoringTotal(end.after, p.id)[c] - scoringTotal(end.before, p.id)[c],
        );
        expect(gained).toEqual(COLORS.map((c) => (p.id === settled.to ? cargo[c] : 0)));
      }
    }
  });

  it("NonNegative: hands, escrows and Bank cash lots", () => {
    for (const s of AUCTION_STATES) {
      for (const p of s.players) expect(p.cash).toBeGreaterThanOrEqual(0);
      for (const b of s.delivery?.bidders ?? []) expect(b.escrow).toBeGreaterThanOrEqual(0);
      for (const lot of s.bank.cashLots) expect(lot).toBeGreaterThanOrEqual(0);
    }
  });

  it("EscrowMatchesBids: escrow is the accepted bids, each applied once", () => {
    for (const s of AUCTION_STATES) {
      for (const b of s.delivery?.bidders ?? []) expect(b.escrow).toBe(total(b));
    }
    for (const step of AUCTION_STEPS) {
      if (step.decision.kind === "sellerDecision") {
        expect(step.after.delivery).toBeNull();
        continue;
      }
      const amount = "amount" in step.choice ? step.choice.amount : -1;
      const escrow = (s: GameState) => s.delivery?.bidders.map((b) => [b.player, b.escrow]);
      expect(escrow(step.after)).toEqual(
        escrow(step.before)?.map(([p, e]) => [
          p,
          p === step.decision.player ? (e ?? 0) + amount : e,
        ]),
      );
    }
  });

  it("BidsCovered: a bidder's total never exceeds its cash at the start plus its loans", () => {
    for (const a of AUCTIONS) {
      const start = opening(a).before;
      for (const [i, step] of a.steps.entries()) {
        for (const b of step.after.delivery?.bidders ?? []) {
          const cash = start.players[b.player]?.cash ?? 0;
          const loans = loansTaken(a.steps.slice(0, i + 1), b.player);
          expect(total(b)).toBeLessThanOrEqual(cash + LOAN_AMOUNT * loans);
        }
      }
    }
  });

  it("MissedIsZero: a missed bid or runoff bid is $0 and takes no loan", () => {
    let checked = 0;
    for (const s of AUCTION_STATES) {
      for (const d of s.openDecisions) {
        if (d.kind !== "deliveryBid" && d.kind !== "runoffBid") continue;
        const choice = defaultChoice(s, d.id);
        expect(choice).toEqual({ kind: d.kind, amount: 0 });
        const after = resolve(s, d.id, choice, "player").state;
        expect(after.players.map((p) => [p.cash, p.loans])).toEqual(
          s.players.map((p) => [p.cash, p.loans]),
        );
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("SellerTimeoutDefault: accept; a surviving tie to the earliest finalist after the seller", () => {
    let tied = 0;
    for (const s of AUCTION_STATES) {
      const d = s.openDecisions.find((x) => x.kind === "sellerDecision");
      const delivery = s.delivery;
      if (!d || !delivery) continue;
      const n = s.players.length;
      const after = (p: number) => (p - delivery.seller + n) % n;
      const earliest = [...delivery.finalists].sort((x, y) => after(x) - after(y))[0];
      const choice = defaultChoice(s, d.id);
      if (delivery.finalists.length > 1) {
        tied += 1;
        expect(choice).toEqual({ kind: "seller", action: "accept", winner: earliest });
      } else {
        expect(choice).toEqual({ kind: "seller", action: "accept" });
      }
    }
    expect(tied).toBeGreaterThan(0);
  });

  it("SealedBids: no event visible to another party carries an amount while its round is open", () => {
    for (const step of AUCTION_STEPS) {
      const kind = step.decision.kind;
      if (kind !== "deliveryBid" && kind !== "runoffBid") continue;
      // No bid closes its round, not even the last one (R-AUC-7, owner decision 2026-11-18).
      expect(sealedRoundLeaks(step.events, step.decision.player)).toEqual([]);
    }
    // A reveal happens exactly when a round's fixed close is resolved (R-AUC-8), and only after
    // every bid of the round is in.
    let closes = 0;
    for (const step of AUCTION_STEPS) {
      const revealed = step.events.some(
        (e) => e.type === "bidsRevealed" || e.type === "runoffRevealed",
      );
      expect(revealed).toBe(step.decision.kind === "roundClose");
      if (step.decision.kind !== "roundClose") continue;
      closes += 1;
      expect(
        step.before.openDecisions.filter((d) => d.kind === "deliveryBid" || d.kind === "runoffBid"),
      ).toEqual([]);
    }
    expect(closes).toBeGreaterThan(0);
  });

  it("RunoffOnlyTied: only the bidders tied for the highest initial bid get runoff decisions", () => {
    for (const step of AUCTION_STEPS) {
      for (const e of step.events) {
        if (e.type !== "decisionOpened" || e.decision.kind !== "runoffBid") continue;
        const bidders = step.after.delivery?.bidders ?? [];
        const best = Math.max(...bidders.map((b) => b.bid ?? 0));
        const tied = bidders.filter((b) => b.bid === best).map((b) => b.player);
        expect(tied.length).toBeGreaterThan(1);
        expect(tied).toContain(e.decision.player);
      }
    }
  });

  it("RunoffAllTied: every tied bidder gets exactly one runoff decision", () => {
    for (const a of SETTLED) {
      const end = settlement(a).before.delivery;
      if (!end) throw new Error("no auction");
      const best = Math.max(...end.bidders.map((b) => b.bid ?? 0));
      const tied = end.bidders.filter((b) => b.bid === best).map((b) => b.player);
      const opened = a.steps
        .flatMap((s) => s.events)
        .filter((e) => e.type === "decisionOpened" && e.decision.kind === "runoffBid")
        .map((e) => (e.type === "decisionOpened" ? e.decision.player : -1));
      expect([...opened].sort()).toEqual(tied.length > 1 ? [...tied].sort() : []);
    }
  });

  it("ChoicesMatchKind: only choices of the decision's own kind are applied", () => {
    const kindOf = {
      deliveryBid: "deliveryBid",
      runoffBid: "runoffBid",
      sellerDecision: "seller",
      roundClose: "roundClose",
    };
    for (const step of AUCTION_STEPS) {
      expect(AUCTION_KINDS).toContain(step.decision.kind);
      expect(step.choice.kind).toBe(kindOf[step.decision.kind as keyof typeof kindOf]);
    }
    const wrong: Choice[] = [
      { kind: "deliveryBid", amount: 0 },
      { kind: "runoffBid", amount: 0 },
      { kind: "seller", action: "accept" },
      { kind: "endTurn" },
    ];
    for (const s of AUCTION_STATES) {
      for (const d of s.openDecisions) {
        for (const choice of wrong) {
          if (choice.kind === kindOf[d.kind as keyof typeof kindOf]) continue;
          expect(validate(s, d.id, choice).ok).toBe(false);
        }
      }
    }
  });

  it("SettlementCorrect: price, subsidy, refunds, the Bank and the scoring area", () => {
    const isBuyout = (c: Choice) => c.kind === "seller" && c.action === "buyout";
    expect(CLEAN.some((a) => isBuyout(settlement(a).choice))).toBe(true);
    expect(CLEAN.some((a) => !isBuyout(settlement(a).choice))).toBe(true);
    for (const a of CLEAN) {
      const step = settlement(a);
      const { before, after, choice } = step;
      const delivery = before.delivery;
      if (!delivery || choice.kind !== "seller") throw new Error("not a settlement");
      const seller = delivery.seller;
      const cash = (s: GameState, p: number) => s.players[p]?.cash ?? Number.NaN;
      const bankCash = (s: GameState) => s.bank.cashLots.reduce((x, y) => x + y, 0);
      const best = Math.max(...delivery.bidders.map(total));
      const price = best;
      // Loans may ride on either action (R-AUC-6).
      const sellerLoans = choice.loans ?? 0;
      const winner =
        choice.action === "accept" ? (choice.winner ?? delivery.finalists[0] ?? -1) : null;
      if (winner !== null) {
        expect(delivery.finalists).toContain(winner);
        expect(
          total(delivery.bidders.find((b) => b.player === winner) ?? { bid: 0, runoffBid: 0 }),
        ).toBe(best);
      }
      // Every bidder but an accepted winner gets its escrow back; the winner's is gone.
      for (const b of delivery.bidders) {
        const back = b.player === winner ? 0 : b.escrow;
        expect(cash(after, b.player)).toBe(cash(before, b.player) + back);
      }
      // Against the start of the auction (the spec's `base`): losers end where they began, plus
      // their loans; an accepted winner paid exactly the price.
      const start = opening(a).before;
      for (const b of delivery.bidders) {
        const base = cash(start, b.player) + LOAN_AMOUNT * loansTaken(a.steps, b.player);
        expect(cash(after, b.player)).toBe(b.player === winner ? base - price : base);
      }
      if (choice.action === "accept") {
        expect(cash(after, seller)).toBe(
          cash(before, seller) + LOAN_AMOUNT * sellerLoans + 2 * price,
        );
        expect(after.supply.cash).toBe(before.supply.cash - LOAN_AMOUNT * sellerLoans - price);
        expect(bankCash(after)).toBe(bankCash(before));
      } else {
        expect(cash(after, seller)).toBe(cash(before, seller) + LOAN_AMOUNT * sellerLoans - price);
        expect(after.supply.cash).toBe(before.supply.cash - LOAN_AMOUNT * sellerLoans);
        expect(bankCash(after)).toBe(bankCash(before) + price);
      }
      const settled = step.events.find((e) => e.type === "deliverySettled");
      expect(settled).toMatchObject({ price, to: winner ?? seller });
    }
  });

  it("AllResolvedWhenDone: settlement leaves none of the auction's decisions open", () => {
    for (const a of SETTLED) {
      // The auction's decisions: those opened before settlement (the next turn's come after).
      const ids = a.steps
        .flatMap((s) => {
          const settledAt = s.events.findIndex((e) => e.type === "deliverySettled");
          return settledAt < 0 ? s.events : s.events.slice(0, settledAt);
        })
        .filter((e) => e.type === "decisionOpened")
        .map((e) => (e.type === "decisionOpened" ? e.decision.id : -1));
      const open = settlement(a).after.openDecisions;
      expect(ids.length).toBeGreaterThan(0);
      expect(open.filter((d) => ids.includes(d.id))).toEqual([]);
      expect(open.filter((d) => AUCTION_KINDS.includes(d.kind))).toEqual([]);
    }
  });

  it("AuctionResolves: from every auction state, timeouts alone settle it within 2 x bidders + 3 steps", () => {
    for (const start of AUCTION_STATES) {
      let state = start;
      let steps = 0;
      // Every bid and runoff bid, each round's close, the seller.
      const bound = 2 * (start.delivery?.bidders.length ?? 0) + 3;
      while (state.delivery && steps <= bound) {
        // In the server's order: a round's close after its bids (lower ids, same deadline).
        const [d] = state.openDecisions;
        if (!d) throw new Error("an auction state with no open decision");
        state = resolve(state, d.id, defaultChoice(state, d.id), "player").state;
        steps += 1;
      }
      expect(state.delivery).toBeNull();
      expect(steps).toBeLessThanOrEqual(bound);
    }
    // Every auction the random games opened settled, except at most the last one of a game cut
    // off by the step limit.
    const unsettled = AUCTIONS.filter((a) => !a.settled);
    for (const a of unsettled) {
      expect(CUT_OFF).toContain(a.game);
      expect(AUCTIONS.filter((x) => x.game === a.game).at(-1)).toBe(a);
    }
    expect(unsettled.length).toBeLessThanOrEqual(CUT_OFF.length);
  });
});
