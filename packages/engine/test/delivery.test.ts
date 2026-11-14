import { describe, expect, it } from "vitest";
import { createGame, type DeliveryAuctionState, type GameState } from "../src/index.js";
import {
  expectOnly,
  expectValid,
  game,
  openOnly,
  player,
  setBids,
  violated,
  withDelivery,
} from "./helpers.js";

function auction(state: GameState): DeliveryAuctionState {
  if (!state.delivery) throw new Error("no delivery auction");
  return state.delivery;
}

/** A 3-player auction in the given phase with the given bids; decisions are set by the caller. */
function at(
  phase: DeliveryAuctionState["phase"],
  bids: (number | null)[],
  runoffBids: (number | null)[] = [],
  runoffBidders: number[] = [],
  finalists: number[] = [],
): GameState {
  const state = setBids(withDelivery(game()), bids, runoffBids);
  Object.assign(auction(state), { phase, runoffBidders, finalists });
  return state;
}

const seller = (state: GameState): GameState =>
  openOnly(state, { id: 5, kind: "sellerDecision", player: 0 });

describe("delivery auction: legal states", () => {
  it("bidding, nobody has bid", () => {
    expectValid(withDelivery(game()));
  });

  it("bidding, one bid in", () => {
    expectValid(openOnly(at("bidding", [4, null]), { id: 2, kind: "deliveryBid", player: 2 }));
  });

  it("bidding with 5 players", () => {
    expectValid(withDelivery(createGame({ players: 5, length: "short", seed: 1 })));
  });

  it("runoff in progress, nobody has added", () => {
    const state = at("runoff", [4, 4], [], [1, 2]);
    openOnly(
      state,
      { id: 3, kind: "runoffBid", player: 1 },
      { id: 4, kind: "runoffBid", player: 2 },
    );
    expectValid(state);
  });

  it("runoff in progress, one runoff bid in", () => {
    expectValid(
      openOnly(at("runoff", [4, 4], [3, null], [1, 2]), { id: 4, kind: "runoffBid", player: 2 }),
    );
  });

  it("runoff between 2 of 3 bidders (4 players)", () => {
    const state = setBids(
      withDelivery(createGame({ players: 4, length: "short", seed: 2 })),
      [4, 2, 4],
    );
    Object.assign(auction(state), { phase: "runoff", runoffBidders: [1, 3] });
    openOnly(
      state,
      { id: 4, kind: "runoffBid", player: 1 },
      { id: 5, kind: "runoffBid", player: 3 },
    );
    expectValid(state);
  });

  it("seller decision with a clear winner and no runoff", () => {
    expectValid(seller(at("sellerDecision", [5, 3], [], [], [1])));
  });

  it("seller decision after a runoff with a winner (the loser added $0)", () => {
    expectValid(seller(at("sellerDecision", [4, 4], [3, 0], [1, 2], [1])));
  });

  it("seller decision still tied after the runoff", () => {
    expectValid(seller(at("sellerDecision", [4, 4], [2, 2], [1, 2], [1, 2])));
  });

  it("seller decision after all bids were $0 and the runoff added $0", () => {
    expectValid(seller(at("sellerDecision", [0, 0], [0, 0], [1, 2], [1, 2])));
  });
});

describe("delivery auction: corrupted states", () => {
  it("rejects an escrow that is not bid + runoff bid", () => {
    const state = seller(at("sellerDecision", [5, 3], [], [], [1]));
    const bidder = auction(state).bidders[1];
    if (!bidder) throw new Error("no bidder");
    bidder.escrow += 1;
    state.supply.cash -= 1;
    expectOnly(state, "deliveryAuction");
  });

  it("rejects a runoff bid from a bidder who was not in the runoff", () => {
    const state = seller(at("sellerDecision", [5, 3], [null, 0], [], [1]));
    expectOnly(state, "deliveryAuction");
  });

  it("rejects finalists that are not exactly the highest totals", () => {
    expectOnly(seller(at("sellerDecision", [4, 4], [3, 0], [1, 2], [1, 2])), "deliveryAuction");
    expectOnly(seller(at("sellerDecision", [5, 3], [], [], [2])), "deliveryAuction");
    expectOnly(seller(at("sellerDecision", [5, 3], [], [], [])), "deliveryAuction");
  });

  it("rejects a seller decision that skipped the runoff of a tie", () => {
    expectOnly(seller(at("sellerDecision", [4, 4], [], [], [1, 2])), "deliveryAuction");
  });

  it("rejects a seller decision with a runoff bid still missing", () => {
    expectOnly(seller(at("sellerDecision", [4, 4], [3, null], [1, 2], [1])), "deliveryAuction");
  });

  it("rejects a runoff with a single participant", () => {
    const state = openOnly(at("runoff", [5, 3], [], [1]), { id: 3, kind: "runoffBid", player: 1 });
    expectOnly(state, "deliveryAuction");
  });

  it("rejects runoff bidders that are not the tie for the highest bid", () => {
    const state = setBids(
      withDelivery(createGame({ players: 4, length: "short", seed: 2 })),
      [4, 2, 4],
    );
    Object.assign(auction(state), { phase: "runoff", runoffBidders: [1, 2, 3] });
    openOnly(
      state,
      { id: 4, kind: "runoffBid", player: 1 },
      { id: 5, kind: "runoffBid", player: 2 },
      { id: 6, kind: "runoffBid", player: 3 },
    );
    expectOnly(state, "deliveryAuction");
  });

  it("rejects finalists or runoff bidders during bidding", () => {
    const state = at("bidding", [null, null], [], [], [1]);
    openOnly(
      state,
      { id: 1, kind: "deliveryBid", player: 1 },
      { id: 2, kind: "deliveryBid", player: 2 },
    );
    expectOnly(state, "deliveryAuction");
  });

  it("rejects a runoff or seller phase with a bid not made", () => {
    expectOnly(seller(at("sellerDecision", [5, null], [], [], [1])), "deliveryAuction");
  });

  it("rejects a seller who is not the active player", () => {
    const state = withDelivery(game());
    state.turn.activePlayer = 1;
    expectOnly(state, "deliveryAuction");
  });

  it("rejects bidders that are not every opponent", () => {
    const state = withDelivery(game());
    auction(state).bidders.pop();
    openOnly(state, { id: 1, kind: "deliveryBid", player: 1 });
    expectOnly(state, "deliveryAuction");
  });

  it("rejects an auction not opened by a Sail action of the actions step", () => {
    const state = withDelivery(game());
    state.turn.actionsUsed = 0;
    expectOnly(state, "deliveryAuction");
  });

  it("rejects cargo at Container Island outside an auction (arriving opens one, R-RULE-27)", () => {
    const state = game();
    const p = player(state, 1);
    state.supply.containers.white -= 1;
    p.ship = { location: "island", cargo: { ...p.ship.cargo, white: 1 } };
    expectOnly(state, "deliveryAuction");
    p.ship.cargo.white = 0;
    state.supply.containers.white += 1;
    expectValid(state);
  });

  it("rejects a seller ship that is not at the island with cargo", () => {
    const state = withDelivery(game());
    player(state, 0).ship.location = "ocean";
    expectOnly(state, "deliveryAuction");
  });
});

describe("delivery auction: open decisions", () => {
  it("rejects a missing bid decision", () => {
    expectOnly(
      openOnly(withDelivery(game()), { id: 1, kind: "deliveryBid", player: 1 }),
      "decisions",
    );
  });

  it("rejects a bid decision for a bidder who has bid", () => {
    const state = openOnly(
      at("bidding", [4, null]),
      { id: 1, kind: "deliveryBid", player: 1 },
      { id: 2, kind: "deliveryBid", player: 2 },
    );
    expectOnly(state, "decisions");
  });

  it("rejects a runoff decision for a runoff bidder who has added", () => {
    const state = openOnly(
      at("runoff", [4, 4], [3, null], [1, 2]),
      { id: 3, kind: "runoffBid", player: 1 },
      { id: 4, kind: "runoffBid", player: 2 },
    );
    expectOnly(state, "decisions");
  });

  it("rejects a runoff decision for a bidder outside the runoff", () => {
    const state = setBids(
      withDelivery(createGame({ players: 4, length: "short", seed: 2 })),
      [4, 2, 4],
    );
    Object.assign(auction(state), { phase: "runoff", runoffBidders: [1, 3] });
    openOnly(
      state,
      { id: 4, kind: "runoffBid", player: 1 },
      { id: 5, kind: "runoffBid", player: 2 },
      { id: 6, kind: "runoffBid", player: 3 },
    );
    expectOnly(state, "decisions");
  });

  it("rejects a seller decision owned by a bidder", () => {
    expectOnly(
      openOnly(at("sellerDecision", [5, 3], [], [], [1]), {
        id: 5,
        kind: "sellerDecision",
        player: 1,
      }),
      "decisions",
    );
  });

  it("rejects a turn decision during a delivery auction", () => {
    const state = seller(at("sellerDecision", [5, 3], [], [], [1]));
    state.openDecisions.push({ id: 6, kind: "turn", player: 0 });
    state.nextDecisionId = 7;
    expect(violated(state)).toEqual(["decisions"]);
  });

  it("rejects delivery decisions with no delivery auction", () => {
    expectOnly(openOnly(game(), { id: 1, kind: "deliveryBid", player: 1 }), "decisions");
    expectOnly(openOnly(game(), { id: 1, kind: "runoffBid", player: 1 }), "decisions");
    expectOnly(openOnly(game(), { id: 1, kind: "sellerDecision", player: 0 }), "decisions");
  });
});
