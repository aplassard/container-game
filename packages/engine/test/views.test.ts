// Player views and the event filter, field by field (R-RULE-13, R-AUC-7, specs/README.md
// obligations 8 and 16). The random-game non-interference tests are in views-games.test.ts.

import { describe, expect, it } from "vitest";
import {
  eventsFor,
  finalScores,
  type GameEvent,
  type GameState,
  type PlayerView,
  scoringCard,
  viewFor,
  visibleTo,
} from "../src/index.js";
import { fixture, structuredCloneJson } from "./fixtures.js";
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

  it("rejects a seat that is not in the game", () => {
    const state = fixture();
    for (const bad of [-1, 3, 1.5, Number.NaN]) {
      expect(() => viewFor(state, bad)).toThrow(/no player/);
    }
  });
});

describe("viewFor: the delivery auction (R-AUC-7)", () => {
  /** Player 0 sells; player 1 has bid $4, player 2 not yet. */
  function bidding(): GameState {
    const state = withDelivery(game());
    setBids(state, [4, null]);
    return openOnly(state, { id: 2, kind: "deliveryBid", player: 2 });
  }

  it("while bidding: others see who has bid, never the amount or the escrow", () => {
    const state = bidding();
    for (const viewer of [0, 2]) {
      const view = viewFor(state, viewer);
      expect(bidderView(view, 1)).toEqual({
        player: 1,
        hasBid: true,
        bid: null,
        inRunoff: false,
        hasRunoffBid: false,
        runoffBid: null,
      });
      expect(bidderView(view, 2)?.hasBid).toBe(false);
      expect(JSON.stringify(view.delivery)).not.toContain("4");
    }
    // The bidder sees its own bid and escrow.
    expect(viewFor(state, 1).you.delivery).toEqual({ bid: 4, runoffBid: null, escrow: 4 });
    expect(viewFor(state, 2).you.delivery).toEqual({ bid: null, runoffBid: null, escrow: 0 });
    expect(viewFor(state, 0).you.delivery).toBeNull();
    expect(viewFor(state, 0).delivery?.cargo).toEqual(player(state, 0).ship.cargo);
  });

  it("in the runoff: initial bids are revealed, runoff bids are not", () => {
    const state = withDelivery(game());
    setBids(state, [5, 5], [2, null]);
    if (!state.delivery) throw new Error("no delivery");
    state.delivery.phase = "runoff";
    state.delivery.runoffBidders = [1, 2];
    openOnly(state, { id: 2, kind: "runoffBid", player: 2 });
    const view = viewFor(state, 2);
    expect(bidderView(view, 1)).toEqual({
      player: 1,
      hasBid: true,
      bid: 5,
      inRunoff: true,
      hasRunoffBid: true,
      runoffBid: null,
    });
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
  });
});

describe("viewFor: a finished game", () => {
  it("adds the final scores, which reveal every card and cash total, but no seed", () => {
    const state = fixture();
    state.phase = "finished";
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
    { type: "bidPlaced", player: 1, visibility: { to: "all" } },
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
    expect(eventsFor(events, 0).map((e) => e.type)).toEqual(["bidPlaced", "turnStarted"]);
    expect(eventsFor(events, 1)).toEqual([events[0], events[1], events[3]]);
    expect(eventsFor(events, 2)).toEqual([events[0], events[2], events[3]]);
    expect(events.filter((e) => visibleTo(e, 1))).toEqual(eventsFor(events, 1));
  });

  it("does not change its input", () => {
    const before = structuredCloneJson(events);
    eventsFor(events, 1);
    expect(events).toEqual(before);
  });
});
