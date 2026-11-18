import { describe, expect, it } from "vitest";
import {
  checkInvariants,
  createGame,
  findViolations,
  type GameState,
  totalCash,
  totalContainers,
} from "../src/index.js";
import {
  addAuction,
  expectOnly,
  game,
  openOnly,
  player,
  tileOf,
  violated,
  withContainerBid,
  withDelivery,
} from "./helpers.js";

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

  it("detects a tile still held in its holder's actions step (WinsAtOwnTurn, pg. 14)", () => {
    const state = game();
    player(state, 0).cash -= 2;
    addAuction(state, { lotKind: "container", lot: 1, holder: 0, cash: 2 });
    expectOnly(state, "bankAuctions");
    // Taken by a Call Bank this very turn: fine.
    Object.assign(state.turn, { calledBank: true, actionsUsed: 1 });
    expect(findViolations(state)).toEqual([]);
  });

  it("detects an active auction in a finished game (ResolveAtEnd, pg. 18)", () => {
    const state = openOnly(withContainerBid(game()));
    state.phase = "finished";
    state.turn.gameEndTriggered = true;
    expectOnly(state, "bankAuctions");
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
    Object.assign(state.turn, { actionsUsed: 1, calledBank: true });
    expect(findViolations(state)).toEqual([]);
    state.turn.gameEndTriggered = true;
    expect(findViolations(state).map((v) => v.message)).toEqual([
      "Call Bank in a turn that won a Bank auction or triggered the game end (pg. 12, 18)",
    ]);
  });
});

/** Every place a container can be, with a way to put one red container there legally. */
const CONTAINER_PLACES: [string, (s: GameState) => void][] = [
  ["the supply", (s) => (s.supply.containers.red += 1)],
  ["a holding area", (s) => (player(s, 0).holdingArea.red += 1)],
  ["a scoring area", (s) => (player(s, 0).scoringArea.red += 1)],
  ["a ship", (s) => (player(s, 0).ship.cargo.red += 1)],
  ["Bank container lot I", (s) => (s.bank.containerLots[0].red += 1)],
  ["Bank container lot II", (s) => (s.bank.containerLots[1].red += 1)],
  ["Bank container lot III", (s) => (s.bank.containerLots[2].red += 1)],
  ["a harbor lot", (s) => (player(s, 1).harborLots[2].red += 1)],
  ["a factory lot", (s) => (player(s, 1).factoryLots[0].red += 1)],
  [
    "the container bid tile",
    (s) => {
      const containers = tileOf();
      containers.harbor[0].red = 1;
      player(s, 1).reserveTokens.harbor[0] = 1;
      addAuction(s, { lotKind: "cash", lot: 0, holder: 1, containers });
    },
  ],
];

describe.each(CONTAINER_PLACES)("container conservation: %s", (_, put) => {
  it("counts a container moved there", () => {
    const state = game();
    player(state, 0).factoryLots[1].red -= 1;
    put(state);
    expect(findViolations(state)).toEqual([]);
  });

  it("detects a container that appears there from nothing", () => {
    const state = game();
    put(state);
    expectOnly(state, "containerConservation");
  });
});

/** Every place cash can be, with a way to put $n there legally. */
const CASH_PLACES: [string, (s: GameState, n: number) => void][] = [
  ["the supply ledger", (s, n) => (s.supply.cash += n)],
  ["a hand", (s, n) => (player(s, 0).cash += n)],
  [
    "the cash bid tile",
    (s, n) => addAuction(s, { lotKind: "container", lot: 0, holder: 1, cash: n }),
  ],
  ["Bank cash lot I", (s, n) => (s.bank.cashLots[0] += n)],
  ["Bank cash lot II", (s, n) => (s.bank.cashLots[1] += n)],
  ["Bank cash lot III", (s, n) => (s.bank.cashLots[2] += n)],
  [
    "delivery escrow",
    (s, n) => {
      withDelivery(s);
      const bidder = s.delivery?.bidders[0];
      if (!bidder) throw new Error("no bidder");
      bidder.bid = n;
      bidder.escrow = n;
      openOnly(s, { id: 2, kind: "deliveryBid", player: 2 });
    },
  ],
];

describe.each(CASH_PLACES)("cash conservation: %s", (_, put) => {
  it("counts cash moved there", () => {
    const state = game();
    player(state, 2).cash -= 3;
    put(state, 3);
    expect(findViolations(state)).toEqual([]);
  });

  it("detects cash that appears there from nothing", () => {
    const state = game();
    put(state, 3);
    expectOnly(state, "cashConservation");
  });
});
