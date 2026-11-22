// Targeted default/seizure tests (pg. 17, R-RULE-12c/12d, R-PROTO-8): rules that one test alone
// pinned before, the turn resuming after a seizure without a second charge, and the `lot`
// spellings of a seizure choice.

import { describe, expect, it } from "vitest";
import { defaultChoice, type GameState, resolve, seizureMoves, validate } from "../src/index.js";
import { seizureHasChoice, seizureLocations } from "../src/seizure.js";
import {
  containerBid,
  eventTypes,
  expectRejected,
  factory,
  fixture,
  giveCargo,
  giveFactoryLots,
  giveHarborLots,
  giveHolding,
  giveScoring,
  harbor,
  openId,
  play,
  player,
  setBuildings,
  setCash,
  setLoans,
  startTurnOf1,
} from "./fixtures.js";

/** Player 1, next to play, with `cash`, 2 loans, nothing seizable and 3 warehouses. */
function defaulter(cash: number): GameState {
  const state = fixture();
  setCash(state, 1, cash);
  setLoans(state, 1, 2);
  giveFactoryLots(state, 1, factory());
  setBuildings(state, 1, ["green"], 3);
  return state;
}

describe("tile containers are never seizable (R-RULE-12d)", () => {
  it("gives no seizure location for containers that are only on the bid tile", () => {
    const state = defaulter(0);
    giveFactoryLots(state, 1, factory({ 1: { green: 1 } }));
    containerBid(state, 1, 2, "green");
    expect(player(state, 1).reserveTokens.factory[1]).toBe(1);
    expect(seizureLocations(player(state, 1), 2)).toEqual([]);
  });

  it("seizes the board container and stops: the tile container is not the next one", () => {
    const state = defaulter(0);
    giveFactoryLots(state, 1, factory({ 1: { green: 1 } }));
    containerBid(state, 1, 2, "green");
    giveHarborLots(state, 1, harbor({ 0: { red: 1 } }));
    expect(seizureLocations(player(state, 1), 2)).toEqual(["harbor"]);
  });
});

describe("the timeout default pays in colour order (R-PROTO-8)", () => {
  it("orders the payment by colour, whichever order the containers were seized in", () => {
    // The ship is seized before the holding area. Both orders of red and white pay red first.
    const layouts: [ship: "red" | "white", holding: "red" | "white"][] = [
      ["white", "red"],
      ["red", "white"],
    ];
    for (const [ship, holding] of layouts) {
      const state = defaulter(0);
      giveCargo(state, 1, { [ship]: 1 });
      giveHolding(state, 1, { [holding]: 1 });
      const paused = startTurnOf1(state).state;
      const choice = defaultChoice(paused, openId(paused));
      expect(choice).toEqual({
        kind: "seizure",
        containers: [
          { color: ship, lot: null },
          { color: holding, lot: null },
        ],
        paymentOrder: ["red", "white"],
      });
      const { events } = play(paused, choice);
      const seized = events.find((e) => e.type === "containersSeized");
      expect(seized?.type === "containersSeized" && seized.placements).toEqual([
        { color: "red", lot: 0 },
        { color: "white", lot: 1 },
      ]);
    }
  });
});

describe("a choice of lot is a real choice (R-PROTO-8)", () => {
  it("opens a decision for the same colour in two harbor lots when one is seized", () => {
    const state = defaulter(1);
    giveHarborLots(state, 1, harbor({ 1: { red: 1 }, 4: { red: 1 } }));
    const paused = startTurnOf1(state).state;
    expect(paused.openDecisions[0]).toMatchObject({ kind: "seizure", locations: ["harbor"] });
    expect(seizureMoves(paused, openId(paused))?.choices.map((c) => c.containers[0])).toEqual([
      { color: "red", lot: 1 },
      { color: "red", lot: 4 },
    ]);
  });

  it("tells the two factory lots apart, and the lone lot from no choice", () => {
    const two = defaulter(1);
    giveFactoryLots(two, 1, factory({ 0: { green: 1 }, 3: { green: 1 } }));
    expect(seizureHasChoice(two, { defaulter: 1, locations: ["factory"] })).toBe(true);
    const one = defaulter(1);
    giveFactoryLots(one, 1, factory({ 3: { green: 2 } }));
    expect(seizureHasChoice(one, { defaulter: 1, locations: ["factory"] })).toBe(false);
  });
});

/** Player 1 defaults on one loan with a choice between two factory lots; player 0 decides. */
function factoryChoice(): GameState {
  const state = defaulter(1);
  giveFactoryLots(state, 1, factory({ 0: { green: 1 }, 2: { green: 1 } }));
  return startTurnOf1(state).state;
}

describe("seizure choice checks", () => {
  it("rejects a lot outside the district: the factory has lots 0-3", () => {
    const state = factoryChoice();
    const choice = (lot: number) => ({
      kind: "seizure",
      containers: [{ color: "green", lot }],
      paymentOrder: ["green"],
    });
    expect(validate(state, openId(state), choice(2))).toEqual({ ok: true });
    expectRejected(
      state,
      choice(4),
      "containers[0].lot must be 0-3 for player 1's factory district",
    );
    expectRejected(state, choice(1000), "containers[0].lot must be 0-3");
  });

  it("rejects a payment order that is not exactly the seized colours", () => {
    const state = defaulter(0);
    giveScoring(state, 1, { red: 1, blue: 1 });
    const paused = startTurnOf1(state).state;
    const containers = [
      { color: "red", lot: null },
      { color: "blue", lot: null },
    ];
    for (const paymentOrder of [
      ["red", "red"],
      ["blue"],
      ["red", "blue", "blue"],
      ["white", "red"],
    ]) {
      expect(
        validate(paused, openId(paused), { kind: "seizure", containers, paymentOrder }).ok,
      ).toBe(false);
    }
    expectRejected(
      paused,
      { kind: "seizure", containers, paymentOrder: ["red", "red"] },
      "paymentOrder must list the seized colours once each (red, blue), got [red, red]",
    );
  });

  it("accepts an omitted lot as null outside the districts, with the same outcome", () => {
    const state = defaulter(0);
    giveScoring(state, 1, { red: 1, blue: 1 });
    const paused = startTurnOf1(state).state;
    const id = openId(paused);
    const containers = [{ color: "red" }, { color: "blue" }];
    const omitted = { kind: "seizure", containers, paymentOrder: ["blue", "red"] };
    const explicit = {
      ...omitted,
      containers: containers.map((c) => ({ ...c, lot: null })),
    };
    expect(validate(paused, id, omitted)).toEqual({ ok: true });
    expect(resolve(paused, id, omitted, "player")).toEqual(resolve(paused, id, explicit, "player"));
  });

  it("still requires a lot in a district when it is omitted", () => {
    const state = factoryChoice();
    expectRejected(
      state,
      { kind: "seizure", containers: [{ color: "green" }], paymentOrder: ["green"] },
      "containers[0].lot must name the lot (0-3) of player 1's factory district",
    );
  });
});

describe("the turn resumes after a seizure without a second charge", () => {
  it("leaves cash, loans, the supply and the Bank cash lots as the interest step left them", () => {
    const paused = factoryChoice();
    // The interest step already took the $1 player 1 had and defaulted on the other loan.
    expect(player(paused, 1).cash).toBe(0);
    const { state: after, events } = play(paused, defaultChoice(paused, openId(paused)));
    expect(eventTypes(events)).toEqual(["decisionResolved", "containersSeized", "decisionOpened"]);
    expect(player(after, 1).cash).toBe(0);
    expect(player(after, 1).loans).toBe(2);
    expect(after.supply.cash).toBe(paused.supply.cash);
    expect(after.bank.cashLots).toEqual(paused.bank.cashLots);
    expect(after.turn).toMatchObject({ activePlayer: 1, step: "actions", actionsUsed: 0 });
    expect(after.openDecisions).toEqual([{ id: 2, kind: "turn", player: 1 }]);
  });
});
