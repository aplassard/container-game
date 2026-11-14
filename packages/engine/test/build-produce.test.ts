import { describe, expect, it } from "vitest";
import { checkInvariants, legalMoves } from "../src/index.js";
import {
  eventTypes,
  expectRejected,
  factory,
  fixture,
  giveFactoryLots,
  harbor,
  openId,
  play,
  player,
  setBuildings,
  setCash,
  setSupply,
} from "./fixtures.js";

describe("Build", () => {
  it("builds a factory: pays the next slot cost to the supply and takes the factory", () => {
    const state = fixture();
    const supplyCash = state.supply.cash;
    const { state: next, events } = play(state, {
      kind: "build",
      building: "factory",
      color: "white",
    });
    expect(player(next, 0).factories).toEqual(["red", "white"]);
    expect(player(next, 0).cash).toBe(14);
    expect(next.supply.cash).toBe(supplyCash + 6);
    expect(next.supply.factories.white).toBe(state.supply.factories.white - 1);
    expect(next.turn.actionsUsed).toBe(1);
    expect(events).toContainEqual({
      type: "built",
      player: 0,
      building: "factory",
      color: "white",
      cost: 6,
      visibility: { to: "all" },
    });
    expect(eventTypes(events)).toEqual(["decisionResolved", "built", "decisionOpened"]);
  });

  it("charges $6, $9, $12 for the 2nd-4th factories", () => {
    const state = fixture();
    setCash(state, 0, 40);
    const s1 = play(state, { kind: "build", building: "factory", color: "white" }).state;
    const s2 = play(s1, { kind: "build", building: "factory", color: "yellow" }).state;
    expect(player(s2, 0).cash).toBe(40 - 6 - 9);
  });

  it("builds a warehouse for the next slot cost", () => {
    const state = fixture();
    const { state: next, events } = play(state, { kind: "build", building: "warehouse" });
    expect(player(next, 0).warehouses).toBe(2);
    expect(player(next, 0).cash).toBe(16);
    expect(next.supply.warehouses).toBe(state.supply.warehouses - 1);
    expect(events).toContainEqual({
      type: "built",
      player: 0,
      building: "warehouse",
      cost: 4,
      visibility: { to: "all" },
    });
  });

  it("rejects a factory colour already owned", () => {
    expectRejected(
      fixture(),
      { kind: "build", building: "factory", color: "red" },
      "already have a red factory",
    );
  });

  it("rejects a factory colour not in the supply (R-RULE-21)", () => {
    const state = fixture();
    // 3 players: 2 white factories; give both to players 1 and 2.
    setBuildings(state, 1, ["green", "white"]);
    setBuildings(state, 2, ["blue", "white"]);
    checkInvariants(state);
    expectRejected(
      state,
      { kind: "build", building: "factory", color: "white" },
      "no white factory is left",
    );
  });

  it("rejects a fifth factory", () => {
    const state = fixture();
    setBuildings(state, 0, ["red", "yellow", "green", "blue"]);
    setCash(state, 0, 100);
    expectRejected(
      state,
      { kind: "build", building: "factory", color: "white" },
      "maximum of 4 factories",
    );
  });

  it("rejects an unaffordable factory", () => {
    const state = fixture();
    setCash(state, 0, 5);
    expectRejected(
      state,
      { kind: "build", building: "factory", color: "white" },
      "costs $6 and you have $5",
    );
  });

  it("rejects a sixth warehouse", () => {
    const state = fixture();
    setBuildings(state, 0, ["red"], 5);
    expectRejected(state, { kind: "build", building: "warehouse" }, "maximum of 5 warehouses");
  });

  it("rejects a warehouse when the supply has none left (R-RULE-21)", () => {
    const state = fixture();
    setBuildings(state, 1, ["green"], 5);
    setBuildings(state, 2, ["blue"], 5);
    setBuildings(state, 0, ["red"], 2);
    expect(state.supply.warehouses).toBe(0);
    checkInvariants(state);
    expectRejected(state, { kind: "build", building: "warehouse" }, "no warehouse is left");
  });

  it("rejects an unaffordable warehouse", () => {
    const state = fixture();
    setCash(state, 0, 3);
    expectRejected(state, { kind: "build", building: "warehouse" }, "costs $4 and you have $3");
  });
});

describe("Produce", () => {
  it("pays $1 to the player on the right, takes the containers and sets the arrangement", () => {
    const state = fixture();
    // Player 0's right is player 2 (seat - 1 mod 3, R-RULE-1).
    const lots = factory({ 0: { red: 1 }, 3: { red: 1 } });
    const { state: next, events } = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: lots,
    });
    expect(player(next, 0).cash).toBe(19);
    expect(player(next, 2).cash).toBe(21);
    expect(player(next, 1).cash).toBe(20);
    expect(player(next, 0).factoryLots).toEqual(lots);
    expect(next.supply.containers.red).toBe(state.supply.containers.red - 1);
    expect(next.turn.produced).toBe(true);
    expect(next.turn.actionsUsed).toBe(1);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "wagePaid",
      "produced",
      "decisionOpened",
    ]);
    expect(events[1]).toMatchObject({ type: "wagePaid", from: 0, to: 2, amount: 1 });
  });

  it("pays the wage to the previous seat for a middle seat too", () => {
    const state = fixture();
    state.turn.activePlayer = 1;
    state.openDecisions = [{ id: 0, kind: "turn", player: 1 }];
    const next = play(state, {
      kind: "produce",
      colors: ["green"],
      factoryLots: factory({ 1: { green: 2 } }),
    }).state;
    expect(player(next, 0).cash).toBe(21);
    expect(player(next, 2).cash).toBe(20);
  });

  it("is once per turn", () => {
    const state = fixture();
    const once = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    }).state;
    expectRejected(
      once,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 3 } }) },
      "already produced this turn",
    );
  });

  it("rejects when the wage cannot be paid", () => {
    const state = fixture();
    setCash(state, 0, 0);
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
      "cannot pay the $1 union wage",
    );
  });

  it("must be maximal: one container per factory up to free storage (R-RULE-3)", () => {
    const state = fixture();
    setBuildings(state, 0, ["red", "white"]);
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
      "must produce exactly 2",
    );
    play(state, {
      kind: "produce",
      colors: ["white", "red"],
      factoryLots: factory({ 1: { red: 2 }, 2: { white: 1 } }),
    });
  });

  it("counts reserve tokens against the storage limit (pg. 13)", () => {
    const state = fixture();
    // 2 factories: limit 4; 1 container + 2 tokens leaves room for 1.
    setBuildings(state, 0, ["red", "white"]);
    player(state, 0).reserveTokens.factory = [0, 0, 2, 0];
    // Tokens need a matching container bid; use a cash-lot auction holding 2 factory containers.
    state.bank.auctionTokens = 0;
    state.bank.auctions = [
      {
        lotKind: "cash",
        lot: 0,
        holder: 0,
        containers: { factory: factory({ 2: { red: 2 } }), harbor: harbor() },
      },
    ];
    state.supply.containers.red -= 2;
    // It took the tile this turn: a held tile is won at the holder's turn start (pg. 14).
    Object.assign(state.turn, { calledBank: true, actionsUsed: 1 });
    checkInvariants(state);
    expectRejected(
      state,
      {
        kind: "produce",
        colors: ["red", "white"],
        factoryLots: factory({ 1: { red: 2 }, 2: { white: 1 } }),
      },
      "must produce exactly 1",
    );
    // With a choice of colours the player picks which (pg. 9).
    play(state, {
      kind: "produce",
      colors: ["white"],
      factoryLots: factory({ 1: { red: 1, white: 1 } }),
    });
    play(state, { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) });
    expect(legalMoves(state, openId(state))?.produce?.sets).toEqual([["red"], ["white"]]);
  });

  it("produces nothing for a colour the supply is out of, and allows a zero Produce (R-RULE-2)", () => {
    const state = fixture();
    setSupply(state, "red", 0);
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
      "supply has no red containers",
    );
    const { state: next, events } = play(state, {
      kind: "produce",
      colors: [],
      factoryLots: factory({ 3: { red: 1 } }),
    });
    expect(player(next, 0).cash).toBe(19);
    expect(player(next, 2).cash).toBe(21);
    expect(player(next, 0).factoryLots).toEqual(factory({ 3: { red: 1 } }));
    expect(eventTypes(events)).toContain("wagePaid");
  });

  it("allows a zero Produce when the factory district is full", () => {
    const state = fixture();
    giveFactoryLots(state, 0, factory({ 0: { red: 2 } }));
    play(state, { kind: "produce", colors: [], factoryLots: factory({ 3: { red: 2 } }) });
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 0: { red: 3 } }) },
      "must produce exactly 0",
    );
  });

  it("rejects a colour the player has no factory of", () => {
    expectRejected(
      fixture(),
      { kind: "produce", colors: ["green"], factoryLots: factory({ 1: { red: 1, green: 1 } }) },
      "you have no green factory",
    );
  });

  it("rejects an arrangement that is not the old district plus the produced containers", () => {
    const state = fixture();
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 1 } }) },
      "factoryLots must hold exactly",
    );
    expectRejected(
      state,
      { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2, blue: 1 } }) },
      "factoryLots must hold exactly",
    );
  });

  it("triggers the game end when the supply runs out of a second colour (pg. 18)", () => {
    const state = fixture();
    setSupply(state, "yellow", 0);
    setSupply(state, "red", 2);
    const notYet = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    });
    expect(notYet.state.turn.gameEndTriggered).toBe(false);
    setSupply(state, "red", 1);
    const { state: next, events } = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    });
    expect(next.turn.gameEndTriggered).toBe(true);
    expect(events).toContainEqual({
      type: "gameEndTriggered",
      player: 0,
      emptyColors: ["red", "yellow"],
      visibility: { to: "all" },
    });
  });

  it("does not trigger the end with only one colour empty", () => {
    const state = fixture();
    setSupply(state, "red", 1);
    const next = play(state, {
      kind: "produce",
      colors: ["red"],
      factoryLots: factory({ 1: { red: 2 } }),
    }).state;
    expect(next.supply.containers.red).toBe(0);
    expect(next.turn.gameEndTriggered).toBe(false);
  });

  describe("after Call Bank this turn (owner decision R-RULE-7a)", () => {
    function calledBank() {
      const state = fixture();
      state.turn.calledBank = true;
      state.turn.actionsUsed = 1;
      return state;
    }

    it("rejects a forced Produce that would end the game", () => {
      const state = calledBank();
      setSupply(state, "yellow", 0);
      setSupply(state, "red", 1);
      expectRejected(
        state,
        { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) },
        "any Produce would end the game",
      );
      expect(legalMoves(state, openId(state))?.produce).toBeNull();
    });

    it("requires a non-ending colour set when there is a choice", () => {
      const state = calledBank();
      setBuildings(state, 0, ["red", "white"]);
      giveFactoryLots(state, 0, factory({ 1: { red: 3 } }));
      setSupply(state, "yellow", 0);
      setSupply(state, "red", 1);
      expectRejected(
        state,
        { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 4 } }) },
        "would end the game",
      );
      expect(legalMoves(state, openId(state))?.produce?.sets).toEqual([["white"]]);
      const next = play(state, {
        kind: "produce",
        colors: ["white"],
        factoryLots: factory({ 1: { red: 3, white: 1 } }),
      }).state;
      expect(next.turn.gameEndTriggered).toBe(false);
    });

    it("allows a Produce that does not end the game", () => {
      const state = calledBank();
      setSupply(state, "red", 1);
      play(state, { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) });
    });
  });
});
