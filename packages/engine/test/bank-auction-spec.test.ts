// The properties of specs/BankAuction.tla, one test each, named after the property and checked
// on every state or step of random games (3, 4 and 5 players, with and without loans). Each
// predicate is written here from the spec, independently of checkInvariants.

import { describe, expect, it } from "vitest";
import {
  type BankAuction,
  type Choice,
  COLORS,
  emptyCounts,
  type GameEvent,
  type GameState,
  resolve,
  SETUP_TABLE,
  sumCounts,
  sumLots,
} from "../src/index.js";
import { playRandomGame } from "./driver.js";

interface Traced {
  before: GameState;
  after: GameState;
  choice: Choice;
  events: GameEvent[];
}

/** Every step of a fixed set of random games, computed once. */
const TRACE: Traced[] = (() => {
  const steps: Traced[] = [];
  let seed = 1;
  for (const players of [3, 4, 5] as const) {
    for (const loans of [true, false]) {
      for (let i = 0; i < 3; i++, seed++) {
        playRandomGame(
          { players, length: "short", seed: seed * 7919 },
          seed,
          700,
          (step) => {
            const { state, events } = resolve(step.before, step.decisionId, step.choice, "player");
            steps.push({ before: step.before, after: state, choice: step.choice, events });
            return state;
          },
          { loans },
        );
      }
    }
  }
  return steps;
})();

const STATES: GameState[] = TRACE.map((t) => t.after);

function sameLot(a: BankAuction, b: BankAuction): boolean {
  return a.lotKind === b.lotKind && a.lot === b.lot;
}

function bid(a: BankAuction): number {
  return a.lotKind === "container"
    ? a.cash
    : sumLots(a.containers.factory) + sumLots(a.containers.harbor);
}

function lotContents(state: GameState, a: BankAuction): string {
  return JSON.stringify(
    a.lotKind === "container" ? state.bank.containerLots[a.lot] : state.bank.cashLots[a.lot],
  );
}

describe("specs/BankAuction.tla properties on random games", () => {
  it("visits enough auction states to be meaningful", () => {
    const withAuction = STATES.filter((s) => s.bank.auctions.length > 0).length;
    expect(withAuction).toBeGreaterThan(500);
    expect(STATES.some((s) => s.bank.auctions.length === 2)).toBe(true);
  });

  it("WinsAtOwnTurn: once its actions begin, the active player holds no tile unless it took one this turn", () => {
    let checked = 0;
    for (const s of STATES) {
      if (s.phase !== "playing" || s.turn.step !== "actions" || s.turn.calledBank) continue;
      checked += 1;
      expect(s.bank.auctions.filter((a) => a.holder === s.turn.activePlayer)).toEqual([]);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("AuctionExits: an auction leaves only by an outbid on its lot, its holder's turn-start win, or game end", () => {
    let exits = 0;
    for (const { before, after, choice, events } of TRACE) {
      for (const a of before.bank.auctions) {
        const b = after.bank.auctions.find((x) => sameLot(x, a));
        if (b?.holder === a.holder) continue;
        exits += 1;
        if (b) {
          expect(choice).toMatchObject({ kind: "callBank", lotKind: a.lotKind, lot: a.lot });
          expect(b.holder).toBe(before.turn.activePlayer);
          continue;
        }
        const win = events.find(
          (e) =>
            e.type === "auctionWon" &&
            e.player === a.holder &&
            e.lot === a.lot &&
            e.lotKind === a.lotKind,
        );
        expect(win).toBeDefined();
        if (win?.type !== "auctionWon") continue;
        if (win.atGameEnd) expect(after.phase).not.toBe("playing");
        else {
          expect(after.turn.activePlayer).toBe(a.holder);
          const turnStart =
            events.some((e) => e.type === "turnStarted" && e.player === a.holder) ||
            before.turn.step !== "actions";
          expect(turnStart).toBe(true);
        }
      }
    }
    expect(exits).toBeGreaterThan(0);
  });

  it("RaisesStrictly: a new holder bids at least 1 more; a holder's bid never changes", () => {
    let raises = 0;
    for (const { before, after } of TRACE) {
      for (const a of before.bank.auctions) {
        const b = after.bank.auctions.find((x) => sameLot(x, a));
        if (!b) continue;
        if (b.holder === a.holder) expect(b).toEqual(a);
        else {
          raises += 1;
          expect(bid(b)).toBeGreaterThanOrEqual(bid(a) + 1);
        }
      }
    }
    expect(raises).toBeGreaterThan(0);
  });

  it("TokenLotFrozen: a lot keeps its contents for the whole life of its auction", () => {
    let checked = 0;
    for (const { before, after } of TRACE) {
      for (const a of before.bank.auctions) {
        if (!after.bank.auctions.some((b) => sameLot(a, b))) continue;
        checked += 1;
        expect(lotContents(after, a)).toBe(lotContents(before, a));
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("AuctionLimits: at most the player count's tokens, one per lot kind, one tile per player", () => {
    for (const s of STATES) {
      const { auctions } = s.bank;
      expect(auctions.length).toBeLessThanOrEqual(SETUP_TABLE[s.config.players].auctionTokens);
      expect(new Set(auctions.map((a) => a.lotKind)).size).toBe(auctions.length);
      expect(new Set(auctions.map((a) => a.holder)).size).toBe(auctions.length);
      // BidsWellFormed: at least $1 / 1 container.
      for (const a of auctions) expect(bid(a)).toBeGreaterThanOrEqual(1);
    }
  });

  it("ReserveTokensMatchTile: reserve tokens mark exactly the player's containers on the tile", () => {
    for (const s of STATES) {
      for (const p of s.players) {
        const tile = s.bank.auctions.find((a) => a.lotKind === "cash" && a.holder === p.id);
        const onTile = tile?.lotKind === "cash" ? tile.containers : null;
        expect(p.reserveTokens.factory).toEqual(
          p.reserveTokens.factory.map((_, i) =>
            onTile ? sumCounts(onTile.factory[i] ?? emptyCounts()) : 0,
          ),
        );
        expect(p.reserveTokens.harbor).toEqual(
          p.reserveTokens.harbor.map((_, i) =>
            onTile ? sumCounts(onTile.harbor[i] ?? emptyCounts()) : 0,
          ),
        );
      }
    }
  });

  it("StorageLimits: containers plus reserve tokens stay within each district's limit", () => {
    for (const s of STATES) {
      for (const p of s.players) {
        const tokensF = p.reserveTokens.factory.reduce((a, b) => a + b, 0);
        const tokensH = p.reserveTokens.harbor.reduce((a, b) => a + b, 0);
        expect(sumLots(p.factoryLots) + tokensF).toBeLessThanOrEqual(2 * p.factories.length);
        expect(sumLots(p.harborLots) + tokensH).toBeLessThanOrEqual(p.warehouses);
      }
    }
  });

  it("CallBankRestrictions: no Call Bank in a turn that won an auction or triggers the end", () => {
    let calls = 0;
    for (const { before, choice } of TRACE) {
      if (choice.kind !== "callBank") continue;
      calls += 1;
      expect(before.turn.wonBankAuction).toBe(false);
      expect(before.turn.gameEndTriggered).toBe(false);
    }
    for (const s of STATES) {
      if (s.turn.calledBank) expect(s.turn.wonBankAuction || s.turn.gameEndTriggered).toBe(false);
    }
    expect(calls).toBeGreaterThan(0);
  });

  it("MoneyConserved: hands, bid-tile cash, delivery escrow, Bank cash lots and the supply ledger sum to 0", () => {
    for (const s of STATES) {
      const hands = s.players.reduce((sum, p) => sum + p.cash, 0);
      const tiles = s.bank.auctions.reduce(
        (sum, a) => sum + (a.lotKind === "container" ? a.cash : 0),
        0,
      );
      // Delivery bids are escrowed (R-AUC-1): out of hand, not yet anyone's.
      const escrow = s.delivery?.bidders.reduce((sum, b) => sum + b.escrow, 0) ?? 0;
      const lots = s.bank.cashLots.reduce((a, b) => a + b, 0);
      expect(hands + tiles + escrow + lots + s.supply.cash).toBe(0);
    }
  });

  it("ContainersConserved: every container is somewhere, bid tiles and holding areas included", () => {
    for (const s of STATES) {
      const perColor = SETUP_TABLE[s.config.players].containersPerColor[s.config.length];
      for (const c of COLORS) {
        let total = s.supply.containers[c] + sumLots(s.bank.containerLots, c);
        for (const p of s.players) {
          total += sumLots(p.factoryLots, c) + sumLots(p.harborLots, c);
          total += p.ship.cargo[c] + p.holdingArea[c] + p.scoringArea[c];
        }
        for (const a of s.bank.auctions) {
          if (a.lotKind === "cash")
            total += sumLots(a.containers.factory, c) + sumLots(a.containers.harbor, c);
        }
        expect(total).toBe(perColor);
      }
    }
  });

  it("ResolveAtEnd: at game end every active auction goes to its holder, in turn order from the active player (R-BANK-4)", () => {
    let resolved = 0;
    for (const { before, after, events } of TRACE) {
      if (after.phase === "finished") expect(after.bank.auctions).toEqual([]);
      if (after.phase === "playing") continue;
      // A step of the game-end sequence: no turn starts and no interest is charged (pg. 18).
      expect(events.some((e) => e.type === "turnStarted" || e.type === "interestPaid")).toBe(false);
      const n = before.players.length;
      const seat = (a: BankAuction): number => (a.holder - before.turn.activePlayer + n) % n;
      const order = [...before.bank.auctions].sort((a, b) => seat(a) - seat(b));
      const wins = events.flatMap((e) =>
        e.type === "auctionWon" ? [[e.player, e.atGameEnd]] : [],
      );
      expect(wins).toEqual(order.slice(0, wins.length).map((a) => [a.holder, true]));
      if (after.phase === "finished") expect(wins.length).toBe(order.length);
      else
        expect(after.openDecisions).toEqual([
          expect.objectContaining({ kind: "bankPlacement", player: order[wins.length]?.holder }),
        ]);
      resolved += wins.length;
    }
    expect(resolved).toBeGreaterThan(0);
  });
});
