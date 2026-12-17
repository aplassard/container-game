import { describe, expect, it } from "vitest";
import { checkInvariants, legalMoves } from "../src/index.js";
import {
  counts,
  eventTypes,
  expectRejected,
  factory,
  fixture,
  giveCargo,
  giveFactoryLots,
  giveHarborLots,
  giveHolding,
  harbor,
  openId,
  play,
  player,
  setBuildings,
  setCash,
} from "./fixtures.js";

/** Player 1 has 2 green at $1 and 1 green at $4; player 0 has 3 warehouses. */
function purchaseFixture() {
  const state = fixture();
  setBuildings(state, 1, ["green", "yellow"]);
  giveFactoryLots(state, 1, factory({ 0: { green: 2 }, 3: { green: 1, yellow: 1 } }));
  setBuildings(state, 0, ["red"], 3);
  checkInvariants(state);
  return state;
}

describe("Factory Purchase", () => {
  it("pays each container's lot price to the seller and moves them to the harbor", () => {
    const state = purchaseFixture();
    const bought = factory({ 0: { green: 2 }, 3: { yellow: 1 } });
    const harborLots = harbor({ 0: { green: 1 }, 4: { green: 1, yellow: 1 } });
    const { state: next, events } = play(state, {
      kind: "factoryPurchase",
      from: 1,
      bought,
      harborLots,
    });
    expect(player(next, 0).cash).toBe(20 - 6);
    expect(player(next, 1).cash).toBe(20 + 6);
    expect(player(next, 2).cash).toBe(20);
    expect(player(next, 1).factoryLots).toEqual(factory({ 3: { green: 1 } }));
    expect(player(next, 0).harborLots).toEqual(harborLots);
    expect(events).toContainEqual({
      type: "factoryPurchased",
      buyer: 0,
      seller: 1,
      bought,
      price: 6,
      harborLots,
      visibility: { to: "all" },
    });
  });

  it("may rearrange the existing harbor containers (pg. 9 step 3)", () => {
    const state = purchaseFixture();
    giveHarborLots(state, 0, harbor({ 0: { blue: 1 } }));
    play(state, {
      kind: "factoryPurchase",
      from: 1,
      bought: factory({ 0: { green: 1 } }),
      harborLots: harbor({ 4: { blue: 1 }, 1: { green: 1 } }),
    });
  });

  it("rejects buying from yourself", () => {
    const state = purchaseFixture();
    expectRejected(
      state,
      {
        kind: "factoryPurchase",
        from: 0,
        bought: factory({ 1: { red: 1 } }),
        harborLots: harbor({ 0: { red: 1 } }),
      },
      "cannot buy your own containers",
    );
  });

  it("rejects a seller that is not a player", () => {
    expectRejected(
      purchaseFixture(),
      { kind: "factoryPurchase", from: 3, bought: factory(), harborLots: harbor() },
      "there is no player 3",
    );
  });

  it("rejects buying nothing (R-RULE-26)", () => {
    expectRejected(
      purchaseFixture(),
      { kind: "factoryPurchase", from: 1, bought: factory(), harborLots: harbor() },
      "at least 1 container",
    );
  });

  it("rejects buying containers the seller's lot does not have", () => {
    expectRejected(
      purchaseFixture(),
      {
        kind: "factoryPurchase",
        from: 1,
        bought: factory({ 1: { green: 1 } }),
        harborLots: harbor({ 0: { green: 1 } }),
      },
      "player 1's $2 lot has 0 green",
    );
  });

  it("rejects an unaffordable purchase", () => {
    const state = purchaseFixture();
    setCash(state, 0, 4);
    expectRejected(
      state,
      {
        kind: "factoryPurchase",
        from: 1,
        bought: factory({ 0: { green: 1 }, 3: { green: 1 } }),
        harborLots: harbor({ 0: { green: 2 } }),
      },
      "cost $5 and you have $4",
    );
  });

  it("rejects exceeding the harbor storage limit, reserve tokens included", () => {
    const state = purchaseFixture();
    giveHarborLots(state, 0, harbor({ 0: { blue: 1 } }));
    expectRejected(
      state,
      {
        kind: "factoryPurchase",
        from: 1,
        bought: factory({ 0: { green: 2 }, 3: { green: 1 } }),
        harborLots: harbor({ 0: { blue: 1, green: 3 } }),
      },
      "room for 2 more",
    );
    // A reserve token takes one of the remaining places (pg. 13).
    player(state, 0).reserveTokens.harbor = [1, 0, 0, 0, 0];
    state.bank.auctionTokens = 0;
    state.bank.auctions = [
      {
        lotKind: "cash",
        lot: 0,
        holder: 0,
        containers: { factory: factory(), harbor: harbor({ 0: { blue: 1 } }) },
      },
    ];
    state.supply.containers.blue -= 1;
    // It took the tile this turn: a held tile is won at the holder's turn start (pg. 14).
    Object.assign(state.turn, { calledBank: true, actionsUsed: 1 });
    checkInvariants(state);
    expectRejected(
      state,
      {
        kind: "factoryPurchase",
        from: 1,
        bought: factory({ 0: { green: 2 } }),
        harborLots: harbor({ 0: { blue: 1, green: 2 } }),
      },
      "room for 1 more",
    );
  });

  it("rejects a harbor arrangement that is not the old harbor plus the bought containers", () => {
    expectRejected(
      purchaseFixture(),
      {
        kind: "factoryPurchase",
        from: 1,
        bought: factory({ 0: { green: 1 } }),
        harborLots: harbor({ 0: { green: 2 } }),
      },
      "harborLots must hold exactly",
    );
  });
});

/** Player 0's ship is docked at player 1's harbor, which holds 2 blue at $2 and 1 white at $6. */
function dockedFixture() {
  const state = fixture();
  setBuildings(state, 1, ["green"], 3);
  giveHarborLots(state, 1, harbor({ 0: { blue: 2 }, 4: { white: 1 } }));
  player(state, 0).ship.location = { harbor: 1 };
  checkInvariants(state);
  return state;
}

describe("Harbor Purchase", () => {
  it("pays the harbor's owner and loads the ship", () => {
    const state = dockedFixture();
    const bought = harbor({ 0: { blue: 1 }, 4: { white: 1 } });
    const { state: next, events } = play(state, { kind: "harborPurchase", bought });
    expect(player(next, 0).cash).toBe(12);
    expect(player(next, 1).cash).toBe(28);
    expect(player(next, 0).ship.cargo).toEqual(counts({ blue: 1, white: 1 }));
    expect(player(next, 1).harborLots).toEqual(harbor({ 0: { blue: 1 } }));
    expect(events).toContainEqual({
      type: "harborPurchased",
      buyer: 0,
      seller: 1,
      bought,
      price: 8,
      anchor: false,
      visibility: { to: "all" },
    });
  });

  it("rejects when the ship is not docked at a harbor", () => {
    const state = dockedFixture();
    player(state, 0).ship.location = "ocean";
    expectRejected(
      state,
      { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }) },
      "must be docked",
    );
  });

  it("rejects buying from harbor lots at the Off-Shore Bank or Container Island", () => {
    for (const location of ["bank", "island"] as const) {
      const state = dockedFixture();
      player(state, 0).ship.location = location;
      checkInvariants(state);
      expectRejected(
        state,
        { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }) },
        "must be docked",
      );
      expect(legalMoves(state, openId(state))?.harborPurchase).toBeNull();
    }
  });

  it("allows partial Bank loads, limited by stock, actions and remaining ship space", () => {
    const state = fixture();
    giveHolding(state, 0, { blue: 2, red: 1 });
    giveCargo(state, 0, { white: 3 });
    setCash(state, 0, 0);
    const choice = { kind: "harborPurchase", load: counts({ blue: 1 }) } as const;
    expectRejected(state, choice, "docked at the Off-Shore Bank");
    player(state, 0).ship.location = "bank";
    expect(legalMoves(state, openId(state))?.bankLoad?.maxLoad).toBe(2);
    expectRejected(state, { ...choice, load: counts() }, "at least 1");
    expectRejected(state, { ...choice, load: counts({ blue: 3 }) }, "holding area has");
    expectRejected(state, { ...choice, load: counts({ blue: 2, red: 1 }) }, "room for 2");
    expectRejected(state, { ...choice, bought: harbor() }, "unexpected field");
    expectRejected(state, { ...choice, loans: 1 }, "unexpected field");
    const partial = play(state, choice).state;
    expect(player(partial, 0).holdingArea).toEqual(counts({ blue: 1, red: 1 }));
    expect(player(partial, 0).ship.cargo).toEqual(counts({ white: 3, blue: 1 }));
    expect(legalMoves(partial, openId(partial))?.bankLoad?.maxLoad).toBe(1);
    const full = play(state, { ...choice, load: counts({ blue: 2 }) }).state;
    expect(legalMoves(full, openId(full))?.bankLoad).toBeNull();
    expectRejected(full, { ...choice, load: counts({ red: 1 }) }, "room for 0");
    const spent = play(partial, { kind: "reprice", district: "harbor", lots: harbor() }).state;
    expect(legalMoves(spent, openId(spent))?.bankLoad).toBeNull();
    expectRejected(spent, choice, "taken your 2 actions");
  });

  it("is still available as the anchor action of a Sail from the ocean", () => {
    const state = dockedFixture();
    player(state, 0).ship.location = "ocean";
    expectRejected(
      state,
      { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }) },
      "must be docked",
    );
    const next = play(state, {
      kind: "sail",
      to: { harbor: 1 },
      purchase: { bought: harbor({ 0: { blue: 1 } }) },
    });
    expect(player(next.state, 0).ship.cargo).toEqual(counts({ blue: 1 }));
    // ...and as a regular action once docked.
    play(next.state, { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }) });
  });

  it("rejects buying nothing (R-RULE-26)", () => {
    expectRejected(
      dockedFixture(),
      { kind: "harborPurchase", bought: harbor() },
      "at least 1 container",
    );
  });

  it("rejects containers the harbor does not have", () => {
    expectRejected(
      dockedFixture(),
      { kind: "harborPurchase", bought: harbor({ 0: { blue: 3 } }) },
      "player 1's $2 lot has 2 blue",
    );
  });

  it("rejects an unaffordable purchase", () => {
    const state = dockedFixture();
    setCash(state, 0, 5);
    expectRejected(
      state,
      { kind: "harborPurchase", bought: harbor({ 4: { white: 1 } }) },
      "cost $6 and you have $5",
    );
  });

  it("rejects exceeding the ship capacity of 5", () => {
    const state = dockedFixture();
    giveCargo(state, 0, { red: 4 });
    expectRejected(
      state,
      { kind: "harborPurchase", bought: harbor({ 0: { blue: 2 } }) },
      "room for 1 more",
    );
  });
});

describe("Reprice", () => {
  it("rearranges one district", () => {
    const state = fixture();
    giveHarborLots(state, 0, harbor({ 0: { blue: 1 } }));
    const lots = factory({ 3: { red: 1 } });
    const { state: next, events } = play(state, { kind: "reprice", district: "factory", lots });
    expect(player(next, 0).factoryLots).toEqual(lots);
    expect(events).toContainEqual({
      type: "repriced",
      player: 0,
      district: "factory",
      lots,
      visibility: { to: "all" },
    });
    const h = play(state, {
      kind: "reprice",
      district: "harbor",
      lots: harbor({ 4: { blue: 1 } }),
    }).state;
    expect(player(h, 0).harborLots).toEqual(harbor({ 4: { blue: 1 } }));
  });

  it("rejects adding, removing or changing containers", () => {
    const state = fixture();
    expectRejected(
      state,
      { kind: "reprice", district: "factory", lots: factory({ 0: { red: 2 } }) },
      "only rearranges",
    );
    expectRejected(
      state,
      { kind: "reprice", district: "factory", lots: factory() },
      "only rearranges",
    );
    expectRejected(
      state,
      { kind: "reprice", district: "factory", lots: factory({ 0: { blue: 1 } }) },
      "only rearranges",
    );
    expectRejected(
      state,
      { kind: "reprice", district: "harbor", lots: harbor({ 0: { red: 1 } }) },
      "only rearranges",
    );
  });
});

describe("Sail", () => {
  it("sails from the ocean to an opponent's harbor, with no purchase", () => {
    const state = fixture();
    const { state: next, events } = play(state, { kind: "sail", to: { harbor: 2 } });
    expect(player(next, 0).ship.location).toEqual({ harbor: 2 });
    expect(events).toContainEqual({
      type: "sailed",
      player: 0,
      from: "ocean",
      to: { harbor: 2 },
      visibility: { to: "all" },
    });
    expect(next.turn.actionsUsed).toBe(1);
  });

  it("takes the free anchor Harbor Purchase on arrival (pg. 11)", () => {
    const state = dockedFixture();
    player(state, 0).ship.location = "ocean";
    const bought = harbor({ 0: { blue: 2 } });
    const { state: next, events } = play(state, {
      kind: "sail",
      to: { harbor: 1 },
      purchase: { bought },
    });
    expect(player(next, 0).ship.cargo).toEqual(counts({ blue: 2 }));
    expect(player(next, 0).cash).toBe(16);
    expect(player(next, 1).cash).toBe(24);
    expect(next.turn.actionsUsed).toBe(1);
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "sailed",
      "harborPurchased",
      "decisionOpened",
    ]);
    expect(events[2]).toMatchObject({ anchor: true, price: 4 });
  });

  it("rejects an invalid anchor purchase", () => {
    const state = dockedFixture();
    player(state, 0).ship.location = "ocean";
    expectRejected(
      state,
      { kind: "sail", to: { harbor: 1 }, purchase: { bought: harbor() } },
      "omit purchase",
    );
    expectRejected(
      state,
      { kind: "sail", to: { harbor: 1 }, purchase: { bought: harbor({ 1: { blue: 1 } }) } },
      "$3 lot has 0 blue",
    );
    giveCargo(state, 0, { red: 5 });
    expectRejected(
      state,
      { kind: "sail", to: { harbor: 1 }, purchase: { bought: harbor({ 0: { blue: 1 } }) } },
      "room for 0 more",
    );
    setCash(state, 0, 1);
    giveCargo(state, 0, {});
    expectRejected(
      state,
      { kind: "sail", to: { harbor: 1 }, purchase: { bought: harbor({ 0: { blue: 1 } }) } },
      "cost $2 and you have $1",
    );
  });

  it("never enters its owner's harbor (pg. 6)", () => {
    expectRejected(fixture(), { kind: "sail", to: { harbor: 0 } }, "never enter your own harbor");
  });

  it("rejects a harbor of a player that does not exist", () => {
    expectRejected(fixture(), { kind: "sail", to: { harbor: 3 } }, "there is no player 3");
  });

  it("goes back to the ocean from a harbor or the Bank, and not from the ocean", () => {
    const docked = dockedFixture();
    const next = play(docked, { kind: "sail", to: "ocean" }).state;
    expect(player(next, 0).ship.location).toBe("ocean");
    expectRejected(fixture(), { kind: "sail", to: "ocean" }, "already in the ocean");
    const atBank = fixture();
    player(atBank, 0).ship.location = "bank";
    expect(player(play(atBank, { kind: "sail", to: "ocean" }).state, 0).ship.location).toBe(
      "ocean",
    );
  });

  it("must pass through the ocean between boards (pg. 11)", () => {
    const state = dockedFixture();
    expectRejected(state, { kind: "sail", to: { harbor: 2 } }, "sail to the ocean first");
    expectRejected(state, { kind: "sail", to: "bank", load: counts() }, "sail to the ocean first");
  });

  it("sails to the Bank and loads from the holding area (R-RULE-9)", () => {
    const state = fixture();
    giveHolding(state, 0, { red: 2, blue: 3 });
    giveCargo(state, 0, { white: 1 });
    const load = counts({ red: 1, blue: 3 });
    const { state: next, events } = play(state, { kind: "sail", to: "bank", load });
    expect(player(next, 0).ship.location).toBe("bank");
    expect(player(next, 0).ship.cargo).toEqual(counts({ white: 1, red: 1, blue: 3 }));
    expect(player(next, 0).holdingArea).toEqual(counts({ red: 1 }));
    expect(events).toContainEqual({
      type: "loaded",
      player: 0,
      containers: load,
      visibility: { to: "all" },
    });
  });

  it("sails to the Bank loading nothing", () => {
    const { events } = play(fixture(), { kind: "sail", to: "bank", load: counts() });
    expect(eventTypes(events)).not.toContain("loaded");
  });

  it("rejects loading more than the holding area has or the ship can take", () => {
    const state = fixture();
    giveHolding(state, 0, { red: 2, blue: 3 });
    expectRejected(
      state,
      { kind: "sail", to: "bank", load: counts({ red: 3 }) },
      "holding area has 2 red, 3 blue",
    );
    giveCargo(state, 0, { white: 3 });
    expectRejected(
      state,
      { kind: "sail", to: "bank", load: counts({ red: 2, blue: 1 }) },
      "room for 2 more",
    );
    expect(legalMoves(state, openId(state))?.sail?.bank?.maxLoad).toBe(2);
  });
});
