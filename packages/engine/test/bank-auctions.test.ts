// Off-Shore Bank auctions (pg. 12-15, 18): Call Bank (start, outbid), bid escrow, the outbid
// return and its returnPlacement decision, winning at the holder's turn start and its
// bankPlacement decision, and the game-end resolution (R-BANK-1..4, R-RULE-7/8/9/15/33/34,
// R-PROTO-7/8).

import { describe, expect, it } from "vitest";
import {
  type BankLotIndex,
  bankPlacementMoves,
  type Color,
  createGame,
  defaultChoice,
  emptyCounts,
  type FactoryLots,
  type GameEvent,
  type GameState,
  type HarborLots,
  legalMoves,
  type PlayerCount,
  resolve,
  returnPlacementMoves,
  type TileContainers,
  validate,
} from "../src/index.js";
import {
  cashBid,
  counts,
  eventTypes,
  expectRejected,
  factory,
  fixture,
  giveFactoryLots,
  giveHarborLots,
  harbor,
  openId,
  placeContainerBid,
  play,
  playAll,
  player,
  setBuildings,
  setCash,
  setLoans,
  setSupply,
  structuredCloneJson,
} from "./fixtures.js";

const END = { kind: "endTurn" } as const;

/** A game in player 0's first turn: the 3-player fixture, or a fresh 4/5-player game. */
function game(players: PlayerCount = 3): GameState {
  if (players === 3) return fixture();
  const state = createGame({ players, length: "standard", seed: 11 });
  state.firstPlayer = 0;
  state.turn.activePlayer = 0;
  state.openDecisions = [{ id: 0, kind: "turn", player: 0 }];
  return state;
}

function tile(f: FactoryLots = factory(), h: HarborLots = harbor()): TileContainers {
  return { factory: f, harbor: h };
}

function bidCash(lot: BankLotIndex, cash: number, loans = 0) {
  return {
    kind: "callBank",
    lotKind: "container",
    lot,
    cash,
    ...(loans > 0 ? { loans } : {}),
  } as const;
}

function bidContainers(lot: BankLotIndex, f: FactoryLots = factory(), h: HarborLots = harbor()) {
  return { kind: "callBank", lotKind: "cash", lot, containers: tile(f, h) } as const;
}

function ofType<T extends GameEvent["type"]>(
  events: readonly GameEvent[],
  type: T,
): Extract<GameEvent, { type: T }>[] {
  return events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
}

/** Ends `n` turns in a row. */
function endTurns(state: GameState, n: number): GameState {
  return playAll(
    state,
    Array.from({ length: n }, () => END),
  );
}

/** Makes `id` the active player of `state` (in its actions step, nothing done yet). */
function activate(state: GameState, id: number): GameState {
  state.turn.activePlayer = id;
  const [decision] = state.openDecisions;
  if (decision) decision.player = id;
  return state;
}

/** Leaves the supply 1 short of the game-end trigger for the active player's factory colour. */
function oneProduceFromEnd(state: GameState): { color: Color; produce: unknown } {
  const p = player(state, state.turn.activePlayer);
  const color = p.factories[0] ?? "red";
  const other = (["red", "yellow", "green", "blue", "white"] as const).find((c) => c !== color);
  if (!other) throw new Error("no other colour");
  setSupply(state, other, 0);
  setSupply(state, color, 1);
  const factoryLots = structuredCloneJson(p.factoryLots);
  factoryLots[0][color] += 1;
  return { color, produce: { kind: "produce", colors: [color], factoryLots } };
}

describe("Call Bank: starting an auction (pg. 12, 14)", () => {
  it("puts a cash bid from the hand on the cash bid tile of a container lot (R-BANK-2)", () => {
    const { state, events } = play(game(), bidCash(0, 5));
    expect(player(state, 0).cash).toBe(15);
    expect(state.bank.auctions).toEqual([{ lotKind: "container", lot: 0, holder: 0, cash: 5 }]);
    expect(state.bank.auctionTokens).toBe(0);
    expect(state.turn).toMatchObject({ calledBank: true, actionsUsed: 1, step: "actions" });
    expect(eventTypes(events)).toEqual(["decisionResolved", "auctionStarted", "decisionOpened"]);
    // Public, and no cash-in-hand total in it (R-RULE-13).
    expect(events[1]).toEqual({
      type: "auctionStarted",
      player: 0,
      auction: { lotKind: "container", lot: 0, holder: 0, cash: 5 },
      visibility: { to: "all" },
    });
  });

  it("puts a container bid on the container bid tile, leaving reserve tokens (pg. 12-13)", () => {
    const state = game();
    setBuildings(state, 0, ["red"], 2);
    giveHarborLots(state, 0, harbor({ 4: { blue: 1 } }));
    const bid = bidContainers(2, factory({ 1: { red: 1 } }), harbor({ 4: { blue: 1 } }));
    const after = play(state, bid).state;
    expect(player(after, 0).factoryLots).toEqual(factory());
    expect(player(after, 0).harborLots).toEqual(harbor());
    expect(player(after, 0).reserveTokens).toEqual({
      factory: [0, 1, 0, 0],
      harbor: [0, 0, 0, 0, 1],
    });
    expect(after.bank.auctions).toEqual([
      { lotKind: "cash", lot: 2, holder: 0, containers: bid.containers },
    ]);
  });

  it("requires an opening bid of at least $1 or 1 container (R-RULE-8a)", () => {
    const state = game();
    expectRejected(state, bidCash(0, 0), "bid at least $1 on container lot I");
    expectRejected(state, bidContainers(0), "bid at least 1 container(s) on cash lot I");
  });

  it("allows an auction on an empty lot (R-RULE-8c), won for nothing", () => {
    const state = game();
    expect(state.bank.containerLots[2]).toEqual(emptyCounts());
    const started = play(state, bidCash(2, 1)).state;
    const { state: after, events } = play(endTurns(started, 2), END);
    expect(ofType(events, "auctionWon")).toMatchObject([{ player: 0, won: emptyCounts() }]);
    expect(player(after, 0).holdingArea).toEqual(emptyCounts());
  });

  it("pays a cash bid only from the hand, with loans taken first (R-RULE-23)", () => {
    const state = game();
    expectRejected(state, bidCash(0, 21), "more than the $20 in your hand");
    expect(validate(state, 0, bidCash(0, 21, 1))).toEqual({ ok: true });
  });

  it("bids only containers in the bidder's factory and harbor districts (pg. 12)", () => {
    const state = game();
    expectRejected(
      state,
      bidContainers(0, factory({ 0: { red: 1 } })),
      "your factory $1 lot has 0 red",
    );
    expectRejected(
      state,
      bidContainers(0, factory(), harbor({ 0: { red: 1 } })),
      "your harbor $2 lot has 0 red",
    );
    expectRejected(
      state,
      { kind: "callBank", lotKind: "cash", lot: 0, containers: { ship: { red: 1 } } },
      'unexpected field "ship"',
    );
    expectRejected(state, bidCash(3 as BankLotIndex, 1), "must be 0, 1 or 2");
    expectRejected(
      state,
      { ...bidCash(0, 1), lotKind: "bank" },
      'choice.lotKind must be "container"',
    );
    expectRejected(state, { ...bidContainers(0), loans: 1 }, 'unexpected field "loans"');
  });

  for (const players of [3, 4] as const) {
    it(`allows one active auction with ${players} players (pg. 14, R-BANK-3)`, () => {
      const state = endTurns(play(game(players), bidCash(0, 5)).state, 1);
      const reason =
        "the Bank already has an active auction (on container lot I): with 3-4 players";
      expectRejected(state, bidCash(1, 1), reason);
      const own = player(state, 1).factoryLots;
      expectRejected(state, bidContainers(0, own), reason);
      expect(legalMoves(state, openId(state))?.callBank?.lots).toEqual([
        expect.objectContaining({
          lotKind: "container",
          lot: 0,
          holder: 0,
          currentBid: 5,
          minBid: 6,
        }),
      ]);
      expect(validate(state, openId(state), bidCash(0, 6)).ok).toBe(true);
    });
  }

  it("allows one cash-lot and one container-lot auction with 5 players (pg. 14, R-BANK-3)", () => {
    let state = endTurns(play(game(5), bidCash(0, 5)).state, 1);
    expectRejected(
      state,
      bidCash(1, 1),
      "already an active auction on container lot I: with 5 players",
    );
    state = play(state, bidContainers(1, player(state, 1).factoryLots)).state;
    expect(state.bank.auctions).toHaveLength(2);
    state = endTurns(state, 1);
    expectRejected(state, bidCash(2, 1), "already an active auction on container lot I");
    expectRejected(
      state,
      bidContainers(0, player(state, 2).factoryLots),
      "already an active auction on cash lot II",
    );
    // Only outbids are offered with 2 active auctions.
    giveHarborLots(state, 2, harbor({ 0: { white: 1 } })); // 2 containers: enough to outbid 1
    const lots = legalMoves(state, openId(state))?.callBank?.lots ?? [];
    expect(lots.map((l) => [l.lotKind, l.lot, l.holder])).toEqual([
      ["container", 0, 0],
      ["cash", 1, 1],
    ]);
  });

  it("is once per turn (pg. 7, 14)", () => {
    const state = play(game(5), bidCash(0, 5)).state;
    expectRejected(
      state,
      bidContainers(1, player(state, 0).factoryLots),
      "already called the Bank this turn",
    );
    expect(legalMoves(state, openId(state))?.callBank).toBeNull();
  });

  it("never outbids the bidder's own bid (R-RULE-8b)", () => {
    const state = play(game(), bidCash(0, 5)).state;
    expectRejected(state, bidCash(0, 6), "you already have the highest bid on container lot I");
  });

  it("is not allowed in a turn in which the player won a Bank auction (pg. 12)", () => {
    const state = game();
    cashBid(state, 1, 0, 3);
    const won = play(state, END).state;
    expect(won.turn.wonBankAuction).toBe(true);
    expectRejected(won, bidCash(1, 1), "won a Bank auction (pg. 12)");
    expect(legalMoves(won, openId(won))?.callBank).toBeNull();
  });

  it("is not allowed after the game-end trigger in the same turn (pg. 12, 18; R-RULE-7a)", () => {
    const state = game();
    const { produce } = oneProduceFromEnd(state);
    const triggered = play(state, produce).state;
    expect(triggered.turn.gameEndTriggered).toBe(true);
    expectRejected(triggered, bidCash(0, 1), "trigger the end of the game");
    expect(legalMoves(triggered, openId(triggered))?.callBank).toBeNull();
  });

  it("makes a game-ending Produce illegal after it in the same turn (R-RULE-7a)", () => {
    const state = game();
    const { produce } = oneProduceFromEnd(state);
    const called = play(state, bidCash(0, 1)).state;
    expectRejected(called, produce, "would end the game");
  });

  it("uses an action", () => {
    const WAREHOUSE = { kind: "build", building: "warehouse" } as const;
    const state = playAll(game(), [WAREHOUSE, WAREHOUSE]);
    expectRejected(state, bidCash(0, 1), "you have taken your 2 actions");
  });
});

describe("Call Bank: outbidding (pg. 12-13)", () => {
  it("raises a cash bid by at least $1; the outbid cash returns to the hand at once", () => {
    const state = endTurns(play(game(), bidCash(0, 5)).state, 1);
    expectRejected(
      state,
      bidCash(0, 5),
      "bid at least $6 on container lot I: at least $1 more than player 0's 5",
    );
    const { state: after, events } = play(state, bidCash(0, 6));
    expect(player(after, 0).cash).toBe(20);
    expect(player(after, 1).cash).toBe(14);
    expect(after.bank.auctions).toEqual([{ lotKind: "container", lot: 0, holder: 1, cash: 6 }]);
    expect(eventTypes(events)).toEqual(["decisionResolved", "outbid", "decisionOpened"]);
    expect(events[1]).toMatchObject({
      player: 1,
      previous: { holder: 0, cash: 5 },
      auction: { holder: 1, cash: 6 },
    });
    expect(after.openDecisions).toEqual([{ id: openId(after), kind: "turn", player: 1 }]);
  });

  /**
   * The pg. 13 example: Blue (player 1) opens with 2 harbor containers (red from $5, yellow from
   * $3) on cash lot III; Purple (player 2) outbids with 3; Blue's containers return and Blue
   * lowers the price of its yellow container.
   */
  function example(): GameState {
    const state = game();
    setBuildings(state, 1, ["green"], 2);
    giveHarborLots(state, 1, harbor({ 3: { red: 1 }, 1: { yellow: 1 } }));
    setBuildings(state, 2, ["blue"], 3);
    giveHarborLots(state, 2, harbor({ 3: { red: 3 } }));
    const opened = play(
      endTurns(state, 1),
      bidContainers(2, factory(), harbor({ 3: { red: 1 }, 1: { yellow: 1 } })),
    ).state;
    expect(player(opened, 1).reserveTokens.harbor).toEqual([0, 1, 0, 1, 0]);
    return endTurns(opened, 1);
  }

  it("raises a container bid by at least 1 container, whatever the colours (pg. 13)", () => {
    const state = example();
    expectRejected(
      state,
      bidContainers(2, factory(), harbor({ 3: { red: 2 } })),
      "bid at least 3 container(s) on cash lot III",
    );
    expect(
      validate(state, openId(state), bidContainers(2, factory(), harbor({ 3: { red: 3 } }))).ok,
    ).toBe(true);
  });

  it("returns the outbid containers to their origin lots and opens returnPlacement (R-RULE-8f)", () => {
    const { state, events } = play(
      example(),
      bidContainers(2, factory(), harbor({ 3: { red: 3 } })),
    );
    const blue = player(state, 1);
    expect(blue.harborLots).toEqual(harbor({ 3: { red: 1 }, 1: { yellow: 1 } }));
    expect(blue.reserveTokens.harbor).toEqual([0, 0, 0, 0, 0]);
    expect(player(state, 2).reserveTokens.harbor).toEqual([0, 0, 0, 3, 0]);
    expect(eventTypes(events)).toEqual(["decisionResolved", "outbid", "decisionOpened"]);
    // The active player has no turn decision while it is open (R-PROTO-7).
    expect(state.openDecisions).toEqual([
      {
        id: openId(state),
        kind: "returnPlacement",
        player: 1,
        returned: tile(factory(), harbor({ 3: { red: 1 }, 1: { yellow: 1 } })),
      },
    ]);
    expect(state.turn).toMatchObject({ activePlayer: 2, actionsUsed: 1, calledBank: true });
  });

  it("lets the outbid player re-place exactly the returned containers, then the turn goes on (pg. 13, R-RULE-33)", () => {
    const state = play(example(), bidContainers(2, factory(), harbor({ 3: { red: 3 } }))).state;
    const id = openId(state);
    expectRejected(
      state,
      {
        kind: "returnPlacement",
        placement: tile(factory(), harbor({ 0: { yellow: 1, green: 1 }, 3: { red: 1 } })),
      },
      "placement.harbor must hold exactly the containers returned",
    );
    expectRejected(
      state,
      {
        kind: "returnPlacement",
        placement: tile(factory({ 0: { yellow: 1 } }), harbor({ 3: { red: 1 } })),
      },
      "placement.factory must hold exactly",
    );
    expectRejected(state, END, 'it takes a {"kind": "returnPlacement"} choice');
    expect(returnPlacementMoves(state, id)?.default).toEqual(defaultChoice(state, id));
    // Blue lowers the price of its yellow container: $3 -> $2.
    const { state: after, events } = play(state, {
      kind: "returnPlacement",
      placement: tile(factory(), harbor({ 0: { yellow: 1 }, 3: { red: 1 } })),
    });
    expect(player(after, 1).harborLots).toEqual(harbor({ 0: { yellow: 1 }, 3: { red: 1 } }));
    expect(eventTypes(events)).toEqual(["decisionResolved", "returnPlaced", "decisionOpened"]);
    expect(after.openDecisions).toEqual([{ id: openId(after), kind: "turn", player: 2 }]);
    expect(after.turn.actionsUsed).toBe(1);
  });

  it("leaves the returned containers where they came from on timeout (R-PROTO-8)", () => {
    const state = play(example(), bidContainers(2, factory(), harbor({ 3: { red: 3 } }))).state;
    const id = openId(state);
    const after = resolve(state, id, defaultChoice(state, id), "player").state;
    expect(player(after, 1).harborLots).toEqual(player(state, 1).harborLots);
  });
});

describe("reserve tokens and the tile's containers (pg. 13, R-RULE-8f)", () => {
  /** Blue's example: factory limit 6, 4 containers + 1 reserve token. */
  function storage(): GameState {
    const state = game();
    setBuildings(state, 0, ["red", "yellow", "green"]);
    giveFactoryLots(state, 0, factory({ 1: { red: 2 }, 2: { green: 2 }, 3: { yellow: 1 } }));
    return play(state, bidContainers(0, factory({ 3: { yellow: 1 } }))).state;
  }

  it("count against the storage limit: 4 containers + 1 token of 6 leave room for 1 (pg. 13)", () => {
    const state = storage();
    const produce = legalMoves(state, openId(state))?.produce;
    expect(produce?.factorySpace).toBe(1);
    expect(produce?.count).toBe(1);
    expectRejected(
      state,
      {
        kind: "produce",
        colors: ["red", "yellow"],
        factoryLots: factory({ 1: { red: 3, yellow: 1 }, 2: { green: 2 } }),
      },
      "must produce exactly 1",
    );
  });

  it("are not in the district: a Reprice moves only the containers left in the lots", () => {
    const state = storage();
    expectRejected(
      state,
      {
        kind: "reprice",
        district: "factory",
        lots: factory({ 0: { red: 2, green: 2, yellow: 1 } }),
      },
      "only rearranges your factory containers",
    );
    expect(
      validate(state, openId(state), {
        kind: "reprice",
        district: "factory",
        lots: factory({ 0: { red: 2, green: 2 } }),
      }).ok,
    ).toBe(true);
  });

  it("cannot be bought while on the tile", () => {
    const state = endTurns(play(game(), bidContainers(0, factory({ 1: { red: 1 } }))).state, 1);
    expectRejected(
      state,
      {
        kind: "factoryPurchase",
        from: 0,
        bought: factory({ 1: { red: 1 } }),
        harborLots: harbor({ 0: { red: 1 } }),
      },
      "player 0's $2 lot has 0 red",
    );
  });
});

describe("winning a Bank auction (pg. 14-15)", () => {
  it("pays a cash bid into the cash lots, collects the container lot, cleans up", () => {
    const state = game();
    cashBid(state, 1, 0, 5);
    const lot = structuredCloneJson(state.bank.containerLots[0]);
    const { state: after, events } = play(state, END);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "auctionWon",
      "decisionOpened",
    ]);
    expect(ofType(events, "auctionWon")).toEqual([
      {
        type: "auctionWon",
        player: 1,
        lotKind: "container",
        lot: 0,
        bid: 5,
        paid: [2, 2, 1],
        won: lot,
        atGameEnd: false,
        visibility: { to: "all" },
      },
    ]);
    // Cash lots $1/$2/$3 receive the $5 from lot I; the container lots are untouched but lot I.
    expect(after.bank.cashLots).toEqual([3, 4, 4]);
    expect(after.bank.containerLots[0]).toEqual(emptyCounts());
    expect(after.bank.containerLots.slice(1)).toEqual(state.bank.containerLots.slice(1));
    expect(player(after, 1).holdingArea).toEqual(lot);
    expect(player(after, 1).cash).toBe(15);
    expect(after.bank).toMatchObject({ auctions: [], auctionTokens: 1 });
    expect(after.turn.wonBankAuction).toBe(true);
  });

  it("charges interest first: winnings cannot pay it (pg. 15, R-RULE-8e)", () => {
    const state = game();
    setCash(state, 1, 0);
    setLoans(state, 1, 1);
    placeContainerBid(state, 1, 2, tile(factory({ 1: { green: 1 } })));
    const { state: after, events } = play(state, END);
    expect(eventTypes(events).slice(2, 6)).toEqual([
      "turnStarted",
      "loanTaken",
      "interestPaid",
      "auctionWon",
    ]);
    expect(player(after, 1).cash).toBe(10 - 1 + 3);
  });

  it("pays a single-colour container bid without a decision and removes the reserve tokens", () => {
    const state = game();
    placeContainerBid(state, 1, 2, tile(factory({ 1: { green: 1 } })));
    const before = structuredCloneJson(state.bank.containerLots);
    const { state: after, events } = play(state, END);
    expect(ofType(events, "auctionWon")).toMatchObject([
      { lotKind: "cash", lot: 2, won: 3, paid: [{ color: "green", lot: 0 }] },
    ]);
    expect(after.bank.containerLots[0]).toEqual({ ...before[0], green: before[0].green + 1 });
    expect(after.bank.cashLots).toEqual([1, 2, 0]);
    expect(player(after, 1).cash).toBe(23);
    expect(player(after, 1).reserveTokens).toEqual({
      factory: [0, 0, 0, 0],
      harbor: [0, 0, 0, 0, 0],
    });
    expect(after.openDecisions.map((d) => d.kind)).toEqual(["turn"]);
  });

  it("opens no bankPlacement when the paid containers are all one colour: one outcome (R-PROTO-8)", () => {
    const state = game();
    setBuildings(state, 1, ["green"], 2);
    giveHarborLots(state, 1, harbor({ 0: { red: 1 }, 2: { red: 1 } }));
    placeContainerBid(state, 1, 1, tile(factory(), harbor({ 0: { red: 1 }, 2: { red: 1 } })));
    const { state: after, events } = play(state, END);
    expect(ofType(events, "auctionWon")).toMatchObject([
      {
        paid: [
          { color: "red", lot: 0 },
          { color: "red", lot: 1 },
        ],
      },
    ]);
    expect(after.openDecisions.map((d) => d.kind)).toEqual(["turn"]);
  });

  /** Player 1 holds a 3-container bid (red, yellow, red) on cash lot II. */
  function multiColour(): GameState {
    const state = game();
    setBuildings(state, 1, ["green"], 3);
    giveHarborLots(state, 1, harbor({ 0: { red: 2, yellow: 1 } }));
    placeContainerBid(state, 1, 1, tile(factory(), harbor({ 0: { red: 2, yellow: 1 } })));
    return state;
  }

  it("lets the winner order a multi-colour payment: bankPlacement, turn paused (pg. 15, R-PROTO-8)", () => {
    const { state, events } = play(multiColour(), END);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "decisionOpened",
    ]);
    const id = openId(state);
    expect(state.openDecisions).toEqual([{ id, kind: "bankPlacement", player: 1 }]);
    expect(state.turn.step).toBe("bankAuctions");
    expect(bankPlacementMoves(state, id)).toEqual({
      decisionId: id,
      player: 1,
      containers: counts({ red: 2, yellow: 1 }),
      lots: [0, 1, 2],
      default: { kind: "bankPlacement", paymentOrder: ["red", "red", "yellow"] },
    });
    expect(defaultChoice(state, id)).toEqual({
      kind: "bankPlacement",
      paymentOrder: ["red", "red", "yellow"],
    });
    expectRejected(
      state,
      { kind: "bankPlacement", paymentOrder: ["red", "yellow", "yellow"] },
      "paymentOrder must list the colours",
    );
    expectRejected(state, END, 'it takes a {"kind": "bankPlacement"} choice');
    const lots = structuredCloneJson(state.bank.containerLots);
    const { state: after, events: won } = play(state, {
      kind: "bankPlacement",
      paymentOrder: ["yellow", "red", "red"],
    });
    expect(eventTypes(won)).toEqual(["decisionResolved", "auctionWon", "decisionOpened"]);
    expect(after.bank.containerLots).toEqual([
      { ...lots[0], yellow: lots[0].yellow + 1 },
      { ...lots[1], red: lots[1].red + 1 },
      { ...lots[2], red: lots[2].red + 1 },
    ]);
    expect(after.bank.cashLots).toEqual([1, 0, 3]);
    expect(after.openDecisions).toEqual([{ id: openId(after), kind: "turn", player: 1 }]);
    expect(after.turn).toMatchObject({ step: "actions", wonBankAuction: true });
  });

  it("wins only at the holder's own turn start (R-RULE-34)", () => {
    const state = game();
    cashBid(state, 2, 0, 1);
    const after = play(state, END).state;
    expect(after.turn.activePlayer).toBe(1);
    expect(after.bank.auctions).toEqual(state.bank.auctions);
  });

  it("skips the other auction's token lot when paying (5 players, pg. 14 c, R-BANK-1)", () => {
    const state = game(5);
    cashBid(state, 1, 0, 4);
    placeContainerBid(state, 2, 0, tile(structuredCloneJson(player(state, 2).factoryLots)));
    const { events } = play(state, END);
    // $4 into the cash lots, skipping cash lot I (player 2's token): II, III, II, III.
    expect(ofType(events, "auctionWon")).toMatchObject([{ player: 1, paid: [0, 2, 2] }]);
  });

  it("loads new winnings while docked and can still sail away (v9 pg. 10)", () => {
    const state = game();
    cashBid(state, 1, 0, 1);
    player(state, 1).ship.location = "bank";
    const lot = structuredCloneJson(state.bank.containerLots[0]);
    const won = play(state, END).state;
    expect(player(won, 1).holdingArea).toEqual(lot);
    expect(player(won, 1).ship.cargo).toEqual(emptyCounts());
    expect(legalMoves(won, openId(won))?.sail?.bank).toBeNull();
    expectRejected(won, { kind: "sail", to: "bank", load: lot }, "sail to the ocean first");
    expect(legalMoves(won, openId(won))?.bankLoad).toEqual({ holdingArea: lot, maxLoad: 2 });
    const { state: loaded, events } = play(won, { kind: "harborPurchase", load: lot });
    expect(eventTypes(events)).toEqual(["decisionResolved", "loaded", "decisionOpened"]);
    expect(loaded.turn.actionsUsed).toBe(1);
    expect(player(loaded, 1).ship.location).toBe("bank");
    expect(player(loaded, 1).cash).toBe(player(won, 1).cash);
    expect(loaded.bank.cashLots).toEqual(won.bank.cashLots);
    expect(legalMoves(loaded, openId(loaded))?.bankLoad).toBeNull();
    expect(play(loaded, { kind: "sail", to: "ocean" }).state.turn.actionsUsed).toBe(2);
    expect(player(loaded, 1).ship.cargo).toEqual(lot);
    expect(player(loaded, 1).holdingArea).toEqual(emptyCounts());
  });
});

describe("game end (pg. 18, R-RULE-15)", () => {
  it("wins every active auction at once, with no interest, then finishes", () => {
    const state = game();
    cashBid(state, 1, 0, 2);
    setLoans(state, 1, 2);
    const { produce } = oneProduceFromEnd(state);
    const lot = structuredCloneJson(state.bank.containerLots[0]);
    const triggered = play(state, produce).state;
    const { state: after, events } = play(triggered, END);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "auctionWon",
      "gameFinished",
    ]);
    expect(ofType(events, "auctionWon")).toMatchObject([{ player: 1, atGameEnd: true, won: lot }]);
    expect(after.phase).toBe("finished");
    expect(player(after, 1).cash).toBe(18);
    expect(player(after, 1).holdingArea).toEqual(lot);
    expect(after.bank.auctions).toEqual([]);
  });

  it("waits in phase ending for the winner's bankPlacement", () => {
    const state = game();
    setBuildings(state, 1, ["green"], 2);
    giveHarborLots(state, 1, harbor({ 0: { red: 1, yellow: 1 } }));
    placeContainerBid(state, 1, 1, tile(factory(), harbor({ 0: { red: 1, yellow: 1 } })));
    const { produce } = oneProduceFromEnd(state);
    const { state: ending, events } = play(play(state, produce).state, END);
    expect(eventTypes(events)).toEqual(["decisionResolved", "turnEnded", "decisionOpened"]);
    expect(ending.phase).toBe("ending");
    expect(ending.openDecisions).toEqual([
      { id: openId(ending), kind: "bankPlacement", player: 1 },
    ]);
    const id = openId(ending);
    const { state: after, events: last } = play(ending, defaultChoice(ending, id));
    expect(eventTypes(last)).toEqual(["decisionResolved", "auctionWon", "gameFinished"]);
    expect(after.phase).toBe("finished");
    expect(after.openDecisions).toEqual([]);
  });

  it("resolves two auctions in turn order from the active player (5 players, R-BANK-4)", () => {
    const state = activate(game(5), 2);
    const { produce } = oneProduceFromEnd(state);
    // Player 1 holds container lot III ($3); player 3 holds cash lot II (1 container).
    cashBid(state, 1, 2, 3);
    placeContainerBid(state, 3, 1, tile(structuredCloneJson(player(state, 3).factoryLots)));
    const { events } = play(play(state, produce).state, END);
    const wins = ofType(events, "auctionWon");
    // From player 2: player 3 first, then player 1, whose $3 may then use cash lot II.
    expect(wins.map((w) => w.player)).toEqual([3, 1]);
    expect(wins[1]?.paid).toEqual([1, 1, 1]);
  });

  it("waits for the first winner's bankPlacement before the next auction (5 players, R-BANK-4)", () => {
    const state = game(5);
    // Player 1 holds a red + yellow container bid on cash lot III; player 4 $3 on container lot II.
    setBuildings(state, 1, ["green"], 2);
    giveHarborLots(state, 1, harbor({ 0: { red: 1, yellow: 1 } }));
    placeContainerBid(state, 1, 2, tile(factory(), harbor({ 0: { red: 1, yellow: 1 } })));
    cashBid(state, 4, 1, 3);
    const { produce } = oneProduceFromEnd(state);
    const cashLots = [...state.bank.cashLots];
    const { state: ending, events } = play(play(state, produce).state, END);
    // Player 1 comes first from player 0: the sequence stops at its placement, nothing is won yet.
    expect(ending.phase).toBe("ending");
    expect(ending.openDecisions).toEqual([
      { id: openId(ending), kind: "bankPlacement", player: 1 },
    ]);
    expect(ofType(events, "auctionWon")).toEqual([]);
    expect(ending.bank.auctions.map((a) => a.holder)).toEqual([1, 4]);
    expect(ending.bank.cashLots).toEqual(cashLots);
    const { state: after, events: last } = play(ending, defaultChoice(ending, openId(ending)));
    expect(ofType(last, "auctionWon").map((w) => w.player)).toEqual([1, 4]);
    // Player 4's $3 is paid after cash lot III lost its token: one dollar in each lot. (Paid
    // while player 1's token was still on lot III it would have gone to lots I, II, I.)
    expect(ofType(last, "auctionWon")[1]).toMatchObject({ paid: [1, 1, 1] });
    expect(after.phase).toBe("finished");
  });
});

describe("Bank auction events", () => {
  it("never carry a cash-in-hand total", () => {
    const state = game();
    setCash(state, 1, 17);
    cashBid(state, 1, 0, 4);
    const { events } = play(state, END);
    for (const e of events) {
      expect(e.visibility).toEqual({ to: "all" });
      expect(JSON.stringify(e)).not.toContain('"cash":13');
    }
  });
});
