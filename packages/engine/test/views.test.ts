// Player views and the event filter, field by field (R-RULE-13, R-AUC-7, specs/README.md
// obligations 8 and 16). The random-game non-interference tests are in views-games.test.ts.

import { describe, expect, it } from "vitest";
import {
  checkInvariants,
  createGame,
  emptyCounts,
  eventsFor,
  finalScores,
  type GameEvent,
  type GameState,
  type PlayerView,
  scoringCard,
  viewFor,
  visibleTo,
} from "../src/index.js";
import { cashBid, containerBid, fixture, structuredCloneJson } from "./fixtures.js";
import { game, openOnly, player, setBids, withDelivery } from "./helpers.js";

/** Every object key anywhere in `value`. */
function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysOf(v, into);
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      keysOf(v, into);
    }
  }
  return into;
}

function bidderView(view: PlayerView, id: number) {
  return view.delivery?.bidders.find((b) => b.player === id);
}

describe("viewFor: the public board and the viewer's own secrets", () => {
  it("shows every public board and only the viewer's own cash and card", () => {
    const state = fixture();
    player(state, 1).cash = 31;
    const view = viewFor(state, 1);
    expect(view.phase).toBe("playing");
    expect(view.config).toEqual({ players: 3, length: "standard" });
    expect(view.you).toEqual({
      player: 1,
      cash: 31,
      scoringCard: scoringCard(player(state, 1).scoringCard),
      delivery: null,
    });
    expect(view.players.map((p) => p.id)).toEqual([0, 1, 2]);
    for (const [i, p] of view.players.entries()) {
      const s = player(state, i);
      expect(Object.keys(p).sort()).toEqual(
        [
          "factories",
          "factoryLots",
          "factoryStorage",
          "harborLots",
          "harborStorage",
          "holdingArea",
          "id",
          "loans",
          "reserveTokens",
          "scoringArea",
          "ship",
          "warehouses",
        ].sort(),
      );
      expect(p.factoryLots).toEqual(s.factoryLots);
      expect(p.harborLots).toEqual(s.harborLots);
      expect(p.ship).toEqual(s.ship);
      expect(p.scoringArea).toEqual(s.scoringArea);
      expect(p.loans).toBe(s.loans);
      expect(p.factoryStorage).toBe(2 * s.factories.length);
      expect(p.harborStorage).toBe(s.warehouses);
    }
    expect(view.bank).toEqual(state.bank);
    expect(view.turn).toEqual(state.turn);
    expect(view.firstPlayer).toBe(state.firstPlayer);
  });

  it("never contains the seed, the PRNG state, the cash ledger or anyone else's cash or card", () => {
    const state = fixture();
    state.config.seed = 424242;
    for (const p of state.players) p.cash = 900_000 + p.id;
    for (const id of [0, 1, 2]) {
      const view = viewFor(state, id);
      const keys = keysOf(view);
      expect(keys.has("seed")).toBe(false);
      expect(keys.has("prng")).toBe(false);
      // The only card in the view is the viewer's own.
      expect(view.players.some((p) => "scoringCard" in p || "cash" in p)).toBe(false);
      expect(Object.keys(view.supply).sort()).toEqual(["containers", "factories", "warehouses"]);
      const json = JSON.stringify(view);
      expect(json).not.toContain("424242");
      for (const other of [0, 1, 2]) {
        expect(json.includes(String(900_000 + other))).toBe(other === id);
      }
    }
  });

  it("lists the viewer's own open decisions with moves, and only who else is waited for", () => {
    const state = fixture();
    const mine = viewFor(state, 0);
    expect(mine.decisions).toHaveLength(1);
    expect(mine.decisions[0]?.kind).toBe("turn");
    expect(mine.decisions[0]?.id).toBe(0);
    expect(mine.waitingFor).toEqual([]);
    const theirs = viewFor(state, 1);
    expect(theirs.decisions).toEqual([]);
    expect(theirs.waitingFor).toEqual([{ id: 0, kind: "turn", player: 0 }]);
  });

  it("is pure and plain JSON", () => {
    const state = fixture();
    const before = structuredCloneJson(state);
    const view = viewFor(state, 2);
    expect(state).toEqual(before);
    expect(structuredCloneJson(view)).toEqual(view);
  });

  it("rejects anything that is not a seat of the game, for views and events", () => {
    const state = fixture();
    const bad: unknown[] = [
      "0",
      "1",
      true,
      false,
      null,
      undefined,
      1.5,
      Number.NaN,
      -1,
      3,
      1e9,
      {},
      [0],
    ];
    for (const seat of bad) {
      expect(() => viewFor(state, seat as number)).toThrow(/no player/);
      expect(() => eventsFor(state, [], seat as number)).toThrow(/no player/);
    }
  });

  it("shows the Bank lots and both held bid tiles with their contents", () => {
    const state = createGame({ players: 5, length: "standard", seed: 3 });
    const holder = player(state, 2);
    const color = holder.factories[0] ?? "red";
    containerBid(state, 2, 1, color);
    cashBid(state, 4, 2, 5);
    checkInvariants(state);
    for (const id of [0, 2, 4]) {
      const view = viewFor(state, id);
      expect(view.bank).toEqual(state.bank);
      expect(view.bank.auctions).toHaveLength(2);
      expect(view.bank.auctions).toContainEqual({
        lotKind: "container",
        lot: 2,
        holder: 4,
        cash: 5,
      });
      const tile = view.bank.auctions.find((a) => a.lotKind === "cash");
      expect(tile?.lotKind === "cash" && tile.containers.factory[1][color]).toBe(1);
      expect(view.players[2]?.reserveTokens.factory[1]).toBe(1);
    }
  });

  it("is a copy: changing any part of a view changes neither the state nor another view", () => {
    const state = withDelivery(game());
    setBids(state, [3, null]);
    openOnly(state, { id: 2, kind: "deliveryBid", player: 2 });
    containerBid(state, 1, 0, "green");
    const before = structuredCloneJson(state);
    const view = viewFor(state, 2);
    const again = structuredCloneJson(viewFor(state, 2));
    // Every nested object or array of the view is changed in place.
    const scramble = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const v of value) scramble(v);
        value.push(-1);
      } else if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        for (const [k, v] of Object.entries(record)) {
          if (typeof v === "number") record[k] = v + 1000;
          else scramble(v);
        }
      }
    };
    scramble(view);
    expect(view.players[0]?.factoryLots[1]).not.toEqual(before.players[0]?.factoryLots[1]);
    expect(state).toEqual(before);
    expect(viewFor(state, 2)).toEqual(again);
  });
});

describe("viewFor: the delivery auction (R-AUC-7)", () => {
  /** Player 0 sells; player 1 has bid $4, player 2 not yet. */
  function bidding(): GameState {
    const state = withDelivery(game());
    setBids(state, [4, null]);
    return openOnly(state, { id: 2, kind: "deliveryBid", player: 2 });
  }

  it("while bidding: others see neither who has bid nor any amount or escrow", () => {
    const state = bidding();
    for (const viewer of [0, 2]) {
      const view = viewFor(state, viewer);
      expect(bidderView(view, 1)).toEqual({
        player: 1,
        hasBid: null,
        bid: null,
        inRunoff: false,
        hasRunoffBid: false,
        runoffBid: null,
      });
      expect(JSON.stringify(view.delivery)).not.toContain("4");
      // Player 1 is still waited for, as if it had not bid (owner decision 2026-11-18).
      expect(view.waitingFor.filter((d) => d.player === 1)).toEqual([
        { id: 1, kind: "deliveryBid", player: 1 },
      ]);
    }
    // The seller does not see whether player 2 has bid either; player 2 sees its own status.
    expect(bidderView(viewFor(state, 0), 2)?.hasBid).toBeNull();
    expect(bidderView(viewFor(state, 2), 2)?.hasBid).toBe(false);
    expect(bidderView(viewFor(state, 1), 1)?.hasBid).toBe(true);
    expect(viewFor(state, 0).waitingFor).toEqual([
      { id: 1, kind: "deliveryBid", player: 1 },
      { id: 2, kind: "deliveryBid", player: 2 },
    ]);
    // The bidder sees its own bid and escrow.
    expect(viewFor(state, 1).you.delivery).toEqual({ bid: 4, runoffBid: null, escrow: 4 });
    expect(viewFor(state, 2).you.delivery).toEqual({ bid: null, runoffBid: null, escrow: 0 });
    expect(viewFor(state, 0).you.delivery).toBeNull();
    expect(viewFor(state, 0).delivery?.cargo).toEqual(player(state, 0).ship.cargo);
  });

  it("a bid changes nothing the other seats see until the round closes, but its loans show", () => {
    const none = withDelivery(game());
    const zero = bidding();
    const borrowed = withDelivery(game());
    setBids(borrowed, [14, null]);
    player(borrowed, 1).loans += 1;
    player(borrowed, 1).cash += 10;
    borrowed.supply.cash -= 10;
    const b = borrowed.delivery?.bidders[0];
    if (!b) throw new Error("no bidder");
    b.bidLoans = 1;
    openOnly(borrowed, { id: 2, kind: "deliveryBid", player: 2 });
    for (const state of [none, zero, borrowed]) checkInvariants(state);
    for (const viewer of [0, 2]) {
      expect(viewFor(zero, viewer)).toEqual(viewFor(none, viewer));
      // The loan is public at once (pg. 16, R-RULE-13; owner decision 2026-11-18): the views
      // differ in player 1's loan count, and in nothing else.
      const shown = viewFor(borrowed, viewer);
      expect(shown.players[1]?.loans).toBe(1);
      const expected = viewFor(none, viewer);
      const one = expected.players[1];
      if (!one) throw new Error("no player 1");
      one.loans = 1;
      expect(shown).toEqual(expected);
    }
    // The bidder itself sees its loan, its bid and its status.
    expect(viewFor(borrowed, 1).players[1]?.loans).toBe(1);
    expect(bidderView(viewFor(borrowed, 1), 1)?.hasBid).toBe(true);
    expect(viewFor(borrowed, 1).you.delivery).toEqual({ bid: 14, runoffBid: null, escrow: 14 });
  });

  it("in the runoff: initial bids are revealed, runoff bids and who has made one are not", () => {
    const state = withDelivery(game());
    setBids(state, [5, 5], [2, null]);
    if (!state.delivery) throw new Error("no delivery");
    state.delivery.phase = "runoff";
    state.delivery.runoffBidders = [1, 2];
    const first = state.delivery.bidders[0];
    if (first) first.runoffDecision = 3;
    openOnly(state, { id: 4, kind: "runoffBid", player: 2 });
    checkInvariants(state);
    const view = viewFor(state, 2);
    expect(bidderView(view, 1)).toEqual({
      player: 1,
      hasBid: true,
      bid: 5,
      inRunoff: true,
      hasRunoffBid: null,
      runoffBid: null,
    });
    expect(view.waitingFor).toEqual([{ id: 3, kind: "runoffBid", player: 1 }]);
    expect(viewFor(state, 0).waitingFor).toEqual([
      { id: 3, kind: "runoffBid", player: 1 },
      { id: 4, kind: "runoffBid", player: 2 },
    ]);
    expect(bidderView(viewFor(state, 0), 2)?.hasRunoffBid).toBeNull();
    expect(bidderView(viewFor(state, 1), 1)?.hasRunoffBid).toBe(true);
    expect(bidderView(viewFor(state, 2), 2)?.hasRunoffBid).toBe(false);
    expect(viewFor(state, 0).delivery?.bidders.map((b) => b.runoffBid)).toEqual([null, null]);
    expect(viewFor(state, 1).you.delivery).toEqual({ bid: 5, runoffBid: 2, escrow: 7 });
    // Player 2's runoff decision lists the revealed bids only.
    const own = view.decisions[0];
    expect(own?.kind).toBe("runoffBid");
    expect(JSON.stringify(own)).not.toContain('"runoffBid":2');
  });

  it("at the seller decision: every amount is revealed", () => {
    const state = withDelivery(game());
    setBids(state, [5, 5], [2, 1]);
    if (!state.delivery) throw new Error("no delivery");
    state.delivery.phase = "sellerDecision";
    state.delivery.runoffBidders = [1, 2];
    state.delivery.finalists = [1];
    openOnly(state, { id: 3, kind: "sellerDecision", player: 0 });
    const view = viewFor(state, 2);
    expect(view.delivery?.bidders.map((b) => [b.bid, b.runoffBid])).toEqual([
      [5, 2],
      [5, 1],
    ]);
    expect(view.delivery?.finalists).toEqual([1]);
    expect(keysOf(view.delivery).has("escrow")).toBe(false);
    // Once both rounds have closed, everyone's status is shown again.
    expect(view.delivery?.bidders.map((b) => [b.hasBid, b.hasRunoffBid])).toEqual([
      [true, true],
      [true, true],
    ]);
  });
});

describe("viewFor: a finished game", () => {
  it("adds the final scores, which reveal every card and cash total, but no seed", () => {
    const state = fixture();
    state.phase = "finished";
    state.turn.gameEndTriggered = true;
    state.openDecisions = [];
    player(state, 2).cash = 777_777;
    state.supply.cash -= 777_777 - 20;
    const view = viewFor(state, 0);
    expect(view.phase).toBe("finished");
    if (view.phase !== "finished") return;
    expect(view.scores).toEqual(finalScores(state));
    expect(JSON.stringify(view)).toContain("777777");
    expect(view.decisions).toEqual([]);
    expect(view.waitingFor).toEqual([]);
    expect(keysOf(view).has("seed")).toBe(false);
    expect(keysOf(view).has("prng")).toBe(false);
  });

  it("has no scores before the end", () => {
    expect("scores" in viewFor(fixture(), 0)).toBe(false);
  });
});

describe("eventsFor / visibleTo (obligation 8)", () => {
  const events: GameEvent[] = [
    {
      type: "deliveryStarted",
      seller: 0,
      cargo: emptyCounts(),
      bidders: [1, 2],
      visibility: { to: "all" },
    },
    {
      type: "bidEscrowed",
      player: 1,
      round: "initial",
      amount: 6,
      visibility: { to: "player", player: 1 },
    },
    {
      type: "bidEscrowed",
      player: 2,
      round: "initial",
      amount: 3,
      visibility: { to: "player", player: 2 },
    },
    { type: "turnStarted", player: 0, visibility: { to: "all" } },
  ];

  it("keeps public events and the viewer's own private events, in order", () => {
    expect(eventsFor(fixture(), events, 0).map((e) => e.type)).toEqual([
      "deliveryStarted",
      "turnStarted",
    ]);
    expect(eventsFor(fixture(), events, 1)).toEqual([events[0], events[1], events[3]]);
    expect(eventsFor(fixture(), events, 2)).toEqual([events[0], events[2], events[3]]);
    expect(events.filter((e) => visibleTo(e, 1))).toEqual(eventsFor(fixture(), events, 1));
  });

  it("visibleTo is total: a non-seat sees public events only (eventsFor validates the seat)", () => {
    expect(events.filter((e) => visibleTo(e, 7)).map((e) => e.type)).toEqual([
      "deliveryStarted",
      "turnStarted",
    ]);
  });

  it("does not change its input", () => {
    const before = structuredCloneJson(events);
    eventsFor(fixture(), events, 1);
    expect(events).toEqual(before);
  });
});
