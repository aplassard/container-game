import { describe, expect, it } from "vitest";
import {
  type BankAuction,
  checkInvariants,
  createGame,
  emptyFactoryLots,
  emptyHarborLots,
  findViolations,
  type GameState,
  type InvariantName,
  InvariantViolation,
  type PlayerState,
  type TileContainers,
  totalCash,
  totalContainers,
} from "../src/index.js";

/** A 3-player game; player 0 has a red factory, player 1 green, player 2 blue. */
function game(): GameState {
  const state = createGame({ players: 3, length: "standard", seed: 11 });
  const colors = ["red", "green", "blue"] as const;
  state.players.forEach((p, i) => {
    const color = colors[i] ?? "red";
    const old = p.factories[0] ?? "red";
    state.supply.factories[old] += 1;
    state.supply.factories[color] -= 1;
    state.supply.containers[old] += 1;
    state.supply.containers[color] -= 1;
    p.factories = [color];
    p.factoryLots = emptyFactoryLots();
    p.factoryLots[1][color] = 1;
  });
  return state;
}

function player(state: GameState, id: number): PlayerState {
  const p = state.players[id];
  if (!p) throw new Error(`no player ${id}`);
  return p;
}

function violated(state: GameState): InvariantName[] {
  return [...new Set(findViolations(state).map((v) => v.invariant))].sort();
}

function expectOnly(state: GameState, ...names: InvariantName[]): void {
  expect(violated(state)).toEqual([...names].sort());
  expect(() => checkInvariants(state)).toThrow(InvariantViolation);
}

describe("checkInvariants on valid states", () => {
  it("accepts a fresh game", () => {
    const state = game();
    expect(findViolations(state)).toEqual([]);
    expect(totalCash(state)).toBe(0);
    expect(totalContainers(state, "white")).toBe(11);
  });

  it("accepts a container bid on a cash lot with matching reserve tokens", () => {
    const state = withContainerBid(game());
    expect(findViolations(state)).toEqual([]);
  });

  it("accepts a cash bid on a container lot paid from hand", () => {
    const state = game();
    player(state, 1).cash -= 5;
    addAuction(state, { lotKind: "container", lot: 0, holder: 1, cash: 5 });
    expect(findViolations(state)).toEqual([]);
  });

  it("accepts a delivery auction with escrowed bids", () => {
    const state = withDelivery(game());
    expect(findViolations(state)).toEqual([]);
  });
});

describe("checkInvariants on corrupted states", () => {
  it("detects $1 created from nothing", () => {
    const state = game();
    player(state, 0).cash += 1;
    expectOnly(state, "cashConservation");
    expect(() => checkInvariants(state)).toThrow(/total cash is 1, expected 0/);
  });

  it("detects a container removed from the game", () => {
    const state = game();
    state.supply.containers.yellow -= 1;
    expectOnly(state, "containerConservation");
    expect(() => checkInvariants(state)).toThrow(/10 yellow containers in the game, expected 11/);
  });

  it("detects an overfilled factory district", () => {
    const state = game();
    state.supply.containers.red -= 2;
    player(state, 0).factoryLots[3].red += 2;
    expectOnly(state, "storageLimit");
    expect(() => checkInvariants(state)).toThrow(/factory district holds 3/);
  });

  it("detects an overfilled harbor district, counting reserve tokens", () => {
    const state = game();
    const p = player(state, 2);
    // Harbor limit 1: one container fits; a bid of it leaves a reserve token that still fills it.
    state.supply.containers.white -= 1;
    p.harborLots[0].white = 1;
    expect(violated(state)).toEqual([]);
    p.harborLots[0].white = 0;
    p.reserveTokens.harbor[0] = 1;
    const containers = tileOf();
    containers.harbor[0].white = 1;
    addAuction(state, { lotKind: "cash", lot: 0, holder: 2, containers });
    expect(violated(state)).toEqual([]);
    state.supply.containers.white -= 1;
    p.harborLots[3].white = 1;
    expectOnly(state, "storageLimit");
  });

  it("counts reserve tokens toward the factory storage limit", () => {
    const state = withContainerBid(game());
    const p = player(state, 2);
    state.supply.containers.blue -= 2;
    p.factoryLots[0].blue += 2; // 2 containers + 1 reserve token > limit 2
    expectOnly(state, "storageLimit");
  });

  it("detects reserve tokens without containers on the tile", () => {
    const state = game();
    player(state, 0).reserveTokens.factory[2] = 1;
    expectOnly(state, "reserveTokens");
  });

  it("detects a container on the tile without its reserve token", () => {
    const state = withContainerBid(game());
    player(state, 2).reserveTokens.factory = [0, 0, 0, 0];
    expectOnly(state, "reserveTokens");
  });

  it("detects an overloaded ship", () => {
    const state = game();
    state.supply.containers.white -= 6;
    player(state, 0).ship.cargo.white = 6;
    expectOnly(state, "ship");
  });

  it("detects a ship in its own harbor", () => {
    const state = game();
    player(state, 1).ship.location = { harbor: 1 };
    expectOnly(state, "ship");
  });

  it("detects a duplicate factory colour", () => {
    const state = game();
    state.supply.factories.red -= 1;
    player(state, 0).factories.push("red");
    expectOnly(state, "buildingConservation", "buildings");
  });

  it("detects a fifth factory and a sixth warehouse", () => {
    const state = game();
    const p = player(state, 0);
    for (const color of ["yellow", "green", "blue", "white"] as const) {
      state.supply.factories[color] -= 1;
      p.factories.push(color);
    }
    state.supply.warehouses -= 5;
    p.warehouses += 5;
    expectOnly(state, "buildings");
  });

  it("detects players out of seat order", () => {
    const state = game();
    state.players.reverse();
    expect(violated(state)).toContain("players");
  });

  it("detects a third loan", () => {
    const state = game();
    player(state, 0).loans = 3;
    expectOnly(state, "loans");
  });

  it("detects negative cash in hand even when the ledger balances", () => {
    const state = game();
    player(state, 0).cash = -1;
    state.supply.cash += 21;
    expectOnly(state, "nonNegative");
  });

  it("detects a fractional amount", () => {
    const state = game();
    player(state, 0).cash += 0.5;
    state.supply.cash -= 0.5;
    expectOnly(state, "integers");
  });

  it("detects a second auction with 3 players", () => {
    const state = withContainerBid(game());
    player(state, 1).cash -= 2;
    addAuction(state, { lotKind: "container", lot: 1, holder: 1, cash: 2 });
    // A 3-player game has only one auction token, so taking a second one leaves -1 in the supply.
    expectOnly(state, "bankAuctions", "nonNegative");
  });

  it("detects two auctions on lots of one kind with 5 players", () => {
    const state = createGame({ players: 5, length: "short", seed: 3 });
    player(state, 1).cash -= 2;
    player(state, 2).cash -= 3;
    addAuction(state, { lotKind: "container", lot: 0, holder: 1, cash: 2 });
    addAuction(state, { lotKind: "container", lot: 1, holder: 2, cash: 3 });
    expectOnly(state, "bankAuctions");
  });

  it("detects an empty Bank bid", () => {
    const state = game();
    addAuction(state, { lotKind: "container", lot: 1, holder: 1, cash: 0 });
    expectOnly(state, "bankAuctions");
  });

  it("detects delivery escrow that does not match the bids", () => {
    const state = withDelivery(game());
    const bidder = state.delivery?.bidders[0];
    if (!bidder) throw new Error("no bidder");
    bidder.escrow += 1;
    state.supply.cash -= 1;
    expectOnly(state, "deliveryAuction");
  });

  it("detects a turn decision for a player who is not active", () => {
    const state = game();
    state.openDecisions = [{ id: 0, kind: "turn", player: (state.turn.activePlayer + 1) % 3 }];
    expectOnly(state, "decisions");
  });

  it("detects a turn decision alongside an out-of-turn decision", () => {
    const state = game();
    state.openDecisions.push({ id: 1, kind: "returnPlacement", player: 0, returned: tileOf() });
    state.nextDecisionId = 2;
    expectOnly(state, "decisions");
  });

  it("detects a decision id that was never issued", () => {
    const state = game();
    state.nextDecisionId = 0;
    expectOnly(state, "decisions");
  });

  it("detects a game in play that waits for nobody", () => {
    const state = game();
    state.openDecisions = [];
    expectOnly(state, "decisions");
  });

  it("detects a Call Bank in the turn that triggered the game end", () => {
    const state = game();
    state.turn.calledBank = true;
    state.turn.gameEndTriggered = true;
    expectOnly(state, "turn");
  });
});

function tileOf(): TileContainers {
  return { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
}

function addAuction(state: GameState, auction: BankAuction): void {
  state.bank.auctionTokens -= 1;
  state.bank.auctions.push(auction);
}

/** Player 2 bids its blue factory container (lot $2) on cash lot III. */
function withContainerBid(state: GameState): GameState {
  const p = player(state, 2);
  p.factoryLots[1].blue -= 1;
  p.reserveTokens.factory[1] = 1;
  const containers = tileOf();
  containers.factory[1].blue = 1;
  addAuction(state, { lotKind: "cash", lot: 2, holder: 2, containers });
  return state;
}

/** Player 0 delivers 2 containers; player 1 has bid $4, player 2 has not bid yet. */
function withDelivery(state: GameState): GameState {
  const seller = player(state, 0);
  state.supply.containers.green -= 2;
  seller.ship = { location: "island", cargo: { ...seller.ship.cargo, green: 2 } };
  player(state, 1).cash -= 4;
  state.delivery = {
    seller: 0,
    phase: "bidding",
    bidders: [
      { player: 1, bid: 4, runoffBid: null, escrow: 4 },
      { player: 2, bid: null, runoffBid: null, escrow: 0 },
    ],
    finalists: [],
  };
  state.openDecisions = [{ id: 1, kind: "deliveryBid", player: 2 }];
  state.nextDecisionId = 3;
  return state;
}
