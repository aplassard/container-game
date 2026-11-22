// Turn step 1: loan interest, forced loans, default and the seizure decision (pg. 6, 14, 17;
// R-RULE-12a-d, R-BANK-1/2, R-PROTO-7/8).

import { describe, expect, it } from "vitest";
import {
  type ColorCounts,
  checkInvariants,
  defaultChoice,
  type GameEvent,
  type GameState,
  resolve,
  type SeizureDecision,
  seizureMoves,
  validate,
} from "../src/index.js";
import { payLoanInterest } from "../src/interest.js";
import {
  cashBid,
  containerBid,
  counts,
  deepFreeze,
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
  structuredCloneJson,
} from "./fixtures.js";

/** Player 1 (whose turn comes next in the fixture) with `cash` in hand and `loans` loans. */
function owing(cash: number, loans: number): GameState {
  const state = fixture();
  setCash(state, 1, cash);
  setLoans(state, 1, loans);
  return state;
}

function ofType<T extends GameEvent["type"]>(
  events: readonly GameEvent[],
  type: T,
): Extract<GameEvent, { type: T }>[] {
  return events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
}

/** Player 1 holds nothing seizable but what the test gives it; 3 warehouses of harbor storage. */
function bare(state: GameState): GameState {
  giveFactoryLots(state, 1, factory());
  setBuildings(state, 1, ["green"], 3);
  return state;
}

function seizureOf(state: GameState): SeizureDecision {
  const [decision] = state.openDecisions;
  if (decision?.kind !== "seizure") throw new Error(`expected a seizure, got ${decision?.kind}`);
  return decision;
}

describe("interest (pg. 17, R-RULE-12b)", () => {
  it("charges nothing with no loans, even with no cash", () => {
    const { state, events } = startTurnOf1(owing(0, 0));
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "decisionOpened",
    ]);
    expect(player(state, 1).cash).toBe(0);
    expect(state.bank.cashLots).toEqual([1, 2, 3]);
  });

  it("charges $1 per loan as one payment from lot I, before the first turn move", () => {
    const one = startTurnOf1(owing(5, 1));
    expect(ofType(one.events, "interestPaid")).toEqual([
      { type: "interestPaid", player: 1, amount: 1, lots: [1, 0, 0], visibility: { to: "all" } },
    ]);
    expect(player(one.state, 1).cash).toBe(4);
    expect(one.state.bank.cashLots).toEqual([2, 2, 3]);

    const two = startTurnOf1(owing(5, 2));
    expect(eventTypes(two.events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "interestPaid",
      "decisionOpened",
    ]);
    expect(ofType(two.events, "interestPaid")[0]?.lots).toEqual([1, 1, 0]);
    expect([player(two.state, 1).cash, player(two.state, 1).loans]).toEqual([3, 2]);
    expect(two.state.turn.step).toBe("actions");
    expect(two.state.openDecisions).toEqual([{ id: 1, kind: "turn", player: 1 }]);
  });

  it("skips a cash lot with an auction token, on whichever lot it is (pg. 14, R-BANK-1)", () => {
    const lotsPaid = (tokenLot: 0 | 1 | 2): number[] | undefined => {
      const state = owing(5, 2);
      containerBid(state, 2, tokenLot, "blue");
      return ofType(startTurnOf1(state).events, "interestPaid")[0]?.lots;
    };
    expect(lotsPaid(0)).toEqual([0, 1, 1]);
    // The rulebook's pg. 17 example: token on lot II, $1 to lot I and $1 to lot III.
    expect(lotsPaid(1)).toEqual([1, 0, 1]);
    expect(lotsPaid(2)).toEqual([1, 1, 0]);
  });

  it("is not affected by a token on a container lot", () => {
    const state = owing(5, 2);
    cashBid(state, 2, 0, 3);
    expect(ofType(startTurnOf1(state).events, "interestPaid")[0]?.lots).toEqual([1, 1, 0]);
  });
});

describe("the forced loan (pg. 17, R-RULE-12a)", () => {
  it("takes a loan when short with 1 loan, then pays; the new loan accrues nothing now", () => {
    const { state, events } = startTurnOf1(owing(0, 1));
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "loanTaken",
      "interestPaid",
      "decisionOpened",
    ]);
    expect(ofType(events, "loanTaken")[0]).toMatchObject({ player: 1, count: 1, forced: true });
    expect(ofType(events, "interestPaid")[0]?.amount).toBe(1);
    expect([player(state, 1).cash, player(state, 1).loans]).toEqual([9, 2]);
  });

  it("cannot use cash on a bid tile, even for interest (pg. 12, R-BANK-2)", () => {
    // Player 1 holds the cash bid tile with $5 on it and has nothing in hand.
    const state = owing(5, 1);
    cashBid(state, 1, 0, 5);
    checkInvariants(state);
    // The turn start would go on to win the auction (a later part), so run the step directly.
    state.turn = { ...state.turn, activePlayer: 1, step: "interest" };
    state.openDecisions = [];
    const events = payLoanInterest(state);
    expect(events.map((e) => e.type)).toEqual(["loanTaken", "interestPaid"]);
    expect([player(state, 1).cash, player(state, 1).loans]).toEqual([9, 2]);
    expect(state.bank.auctions[0]).toMatchObject({ lotKind: "container", cash: 5 });
  });
});

describe("default (pg. 17, R-RULE-12a/12c/12d)", () => {
  it("at the loan limit with $1: pays $1 and defaults on the other loan", () => {
    const before = owing(1, 2);
    const { state, events } = startTurnOf1(before);
    expect(ofType(events, "interestPaid")[0]?.amount).toBe(1);
    expect(ofType(events, "defaulted")).toEqual([
      { type: "defaulted", player: 1, unpaid: 1, visibility: { to: "all" } },
    ]);
    // The only container: player 1's green in the $2 factory lot; no choice, applied at once.
    expect(ofType(events, "containersSeized")).toEqual([
      {
        type: "containersSeized",
        player: 1,
        decidedBy: 0,
        containers: [{ location: "factory", color: "green", lot: 1 }],
        placements: [{ color: "green", lot: 0 }],
        visibility: { to: "all" },
      },
    ]);
    expect([player(state, 1).cash, player(state, 1).loans]).toEqual([0, 2]);
    expect(state.bank.containerLots[0].green).toBe(before.bank.containerLots[0].green + 1);
    expect(eventTypes(events)).not.toContain("loanTaken");
  });

  it("at the loan limit with $0: defaults twice, seizing one container per unpaid loan", () => {
    const state = bare(owing(0, 2));
    giveHolding(state, 1, { white: 3 });
    const { state: after, events } = startTurnOf1(state);
    expect(eventTypes(events)).not.toContain("interestPaid");
    expect(ofType(events, "defaulted")[0]?.unpaid).toBe(2);
    expect(ofType(events, "containersSeized")[0]?.containers).toEqual([
      { location: "holdingArea", color: "white", lot: null },
      { location: "holdingArea", color: "white", lot: null },
    ]);
    expect(player(after, 1).holdingArea).toEqual(counts({ white: 1 }));
    expect(player(after, 1).loans).toBe(2);
    expect(after.openDecisions).toEqual([{ id: 1, kind: "turn", player: 1 }]);
  });

  const order: [string, (s: GameState) => void, string[]][] = [
    ["scoring area first", (s) => giveScoring(s, 1, { red: 2 }), ["scoringArea", "scoringArea"]],
    [
      "scoring area, then the ship",
      (s) => {
        giveScoring(s, 1, { red: 1 });
        giveCargo(s, 1, { red: 3 });
      },
      ["scoringArea", "ship"],
    ],
    [
      "ship, then the holding area",
      (s) => {
        giveCargo(s, 1, { red: 1 });
        giveHolding(s, 1, { red: 3 });
      },
      ["ship", "holdingArea"],
    ],
    [
      "holding area, then the harbor",
      (s) => {
        giveHolding(s, 1, { red: 1 });
        giveHarborLots(s, 1, harbor({ 0: { red: 1 } }));
      },
      ["holdingArea", "harbor"],
    ],
    [
      "harbor, then the factory",
      (s) => {
        // One colour, so the payment order is no choice and the seizure applies at once.
        giveHarborLots(s, 1, harbor({ 0: { green: 1 } }));
        giveFactoryLots(s, 1, factory({ 0: { green: 1 } }));
      },
      ["harbor", "factory"],
    ],
    [
      "every location stocked: the first two in order",
      (s) => {
        giveScoring(s, 1, { red: 1 });
        giveCargo(s, 1, { red: 1 });
        giveHolding(s, 1, { red: 1 });
        giveHarborLots(s, 1, harbor({ 0: { red: 1 } }));
      },
      ["scoringArea", "ship"],
    ],
  ];

  for (const [name, setup, expected] of order) {
    it(`seizes in pg. 17 order, re-evaluated after each seizure: ${name}`, () => {
      const state = bare(owing(0, 2));
      setup(state);
      checkInvariants(state);
      const events = startTurnOf1(state).events;
      expect(ofType(events, "containersSeized")[0]?.containers.map((c) => c.location)).toEqual(
        expected,
      );
    });
  }

  it("never seizes containers on the container bid tile (R-RULE-12d)", () => {
    // Player 1 bid its only container on cash lot III; it holds 2 loans and no cash.
    const state = owing(0, 2);
    containerBid(state, 1, 2, "green");
    state.turn = { ...state.turn, activePlayer: 1, step: "interest" };
    state.openDecisions = [];
    const events = payLoanInterest(state);
    expect(events.map((e) => e.type)).toEqual(["defaulted", "interestForgiven"]);
    expect(events[1]).toEqual({ type: "interestForgiven", player: 1, amount: 2 });
    expect(state.bank.auctions[0]).toMatchObject({ lotKind: "cash", holder: 1 });
  });

  it("forgives the unpaid interest with nothing seizable, and the turn goes on (pg. 17)", () => {
    const { state, events } = startTurnOf1(bare(owing(0, 2)));
    expect(eventTypes(events)).toEqual([
      "decisionResolved",
      "turnEnded",
      "turnStarted",
      "defaulted",
      "interestForgiven",
      "decisionOpened",
    ]);
    expect(ofType(events, "interestForgiven")[0]?.amount).toBe(2);
    expect(player(state, 1).loans).toBe(2);
    expect(state.openDecisions).toEqual([{ id: 1, kind: "turn", player: 1 }]);
  });

  it("forgives only what it cannot seize: one container for two unpaid loans", () => {
    const { events } = startTurnOf1(owing(0, 2));
    expect(ofType(events, "containersSeized")[0]?.containers).toHaveLength(1);
    expect(ofType(events, "interestForgiven")[0]?.amount).toBe(1);
  });

  it("pays seized containers into container lots, skipping a lot with a token", () => {
    const state = bare(owing(0, 2));
    giveScoring(state, 1, { red: 2 });
    cashBid(state, 2, 0, 1);
    const events = startTurnOf1(state).events;
    expect(ofType(events, "containersSeized")[0]?.placements).toEqual([
      { color: "red", lot: 1 },
      { color: "red", lot: 2 },
    ]);
  });
});

describe("the seizure decision (R-PROTO-7, R-PROTO-8)", () => {
  it("is not opened when every outcome is the same", () => {
    const cases: ((s: GameState) => void)[] = [
      (s) => giveScoring(s, 1, { red: 2 }),
      // The same colour from two lots of a district, both seized: one outcome.
      (s) => giveFactoryLots(s, 1, factory({ 0: { green: 1 }, 3: { green: 1 } })),
      (s) => giveHarborLots(s, 1, harbor({ 2: { red: 2 } })),
    ];
    for (const setup of cases) {
      const state = bare(owing(0, 2));
      setup(state);
      const { state: after, events } = startTurnOf1(state);
      expect(ofType(events, "containersSeized")).toHaveLength(1);
      expect(after.openDecisions.map((d) => d.kind)).toEqual(["turn"]);
    }
  });

  it("is opened for the player on the right when there is a choice within a location", () => {
    const state = bare(owing(1, 2));
    giveFactoryLots(state, 1, factory({ 0: { green: 1 }, 2: { green: 1 } }));
    const { state: after, events } = startTurnOf1(state);
    expect(ofType(events, "defaulted")[0]?.unpaid).toBe(1);
    expect(eventTypes(events)).not.toContain("containersSeized");
    expect(after.openDecisions).toEqual([
      { id: 1, kind: "seizure", player: 0, defaulter: 1, locations: ["factory"] },
    ]);
    expect(ofType(events, "decisionOpened")[0]?.decision).toEqual(after.openDecisions[0]);
    // The turn waits in the interest step: no turn decision (R-PROTO-7).
    expect(after.turn.step).toBe("interest");
    expect(after.turn.activePlayer).toBe(1);
  });

  it("is opened when only the payment order is a choice (two colours)", () => {
    const state = bare(owing(0, 2));
    giveScoring(state, 1, { red: 1, blue: 1 });
    const after = startTurnOf1(state).state;
    expect(seizureOf(after).locations).toEqual(["scoringArea", "scoringArea"]);
    expect(seizureMoves(after, openId(after))?.choices).toHaveLength(4);
  });

  it("is owned by the previous seat, wrapping round (R-RULE-1)", () => {
    // Player 0 defaults: start its turn from player 2's.
    const state = fixture();
    setLoans(state, 0, 2);
    setCash(state, 0, 0);
    giveScoring(state, 0, { red: 1, blue: 1 });
    state.turn.activePlayer = 2;
    state.openDecisions = [{ id: 0, kind: "turn", player: 2 }];
    const after = play(state, { kind: "endTurn" }).state;
    expect(seizureOf(after)).toMatchObject({ player: 2, defaulter: 0 });
  });

  /** Player 1 defaults on one loan with a real choice in its harbor; player 0 decides. */
  function harborChoice(): GameState {
    const state = bare(owing(1, 2));
    giveHarborLots(state, 1, harbor({ 3: { red: 1 }, 1: { white: 1, blue: 1 } }));
    return startTurnOf1(state).state;
  }

  it("resolves the choice, then the turn resumes: next step, then the defaulter's turn move", () => {
    const state = harborChoice();
    const choice = {
      kind: "seizure",
      containers: [{ color: "red", lot: 3 }],
      paymentOrder: ["red"],
    };
    const { state: after, events } = play(state, choice);
    expect(eventTypes(events)).toEqual(["decisionResolved", "containersSeized", "decisionOpened"]);
    expect(events[0]).toMatchObject({ decisionId: 1, player: 0 });
    expect(ofType(events, "containersSeized")[0]).toMatchObject({
      player: 1,
      decidedBy: 0,
      containers: [{ location: "harbor", color: "red", lot: 3 }],
      placements: [{ color: "red", lot: 0 }],
    });
    expect(player(after, 1).harborLots).toEqual(harbor({ 1: { white: 1, blue: 1 } }));
    expect(after.turn.step).toBe("actions");
    expect(after.openDecisions).toEqual([{ id: 2, kind: "turn", player: 1 }]);
    // The defaulter keeps their loans (pg. 17).
    expect(player(after, 1).loans).toBe(2);
  });

  it("defaults on timeout to the cheapest lot, then colour order (R-PROTO-8)", () => {
    const state = harborChoice();
    expect(defaultChoice(state, 1)).toEqual({
      kind: "seizure",
      containers: [{ color: "blue", lot: 1 }],
      paymentOrder: ["blue"],
    });
    const after = resolve(state, 1, defaultChoice(state, 1), "player").state;
    expect(player(after, 1).harborLots).toEqual(harbor({ 1: { white: 1 }, 3: { red: 1 } }));
  });

  it("defaults outside the districts to colour order, and pays in colour order", () => {
    const state = bare(owing(0, 2));
    giveScoring(state, 1, { white: 1, yellow: 1, blue: 1 });
    const after = startTurnOf1(state).state;
    expect(defaultChoice(after, openId(after))).toEqual({
      kind: "seizure",
      containers: [
        { color: "yellow", lot: null },
        { color: "blue", lot: null },
      ],
      paymentOrder: ["yellow", "blue"],
    });
  });

  it("puts the colours into lots in the chosen payment order, skipping a token lot", () => {
    const state = bare(owing(0, 2));
    giveScoring(state, 1, { red: 1, blue: 1 });
    cashBid(state, 2, 1, 2);
    const paused = startTurnOf1(state).state;
    const choice = {
      kind: "seizure",
      containers: [
        { color: "red", lot: null },
        { color: "blue", lot: null },
      ],
      paymentOrder: ["blue", "red"],
    };
    const { state: after, events } = play(paused, choice);
    expect(ofType(events, "containersSeized")[0]?.placements).toEqual([
      { color: "blue", lot: 0 },
      { color: "red", lot: 2 },
    ]);
    expect(after.bank.containerLots[1]).toEqual(paused.bank.containerLots[1]);
  });

  it("rejects illegal seizure choices, leaving the state unchanged", () => {
    const state = harborChoice();
    const ok = { kind: "seizure", containers: [{ color: "red", lot: 3 }], paymentOrder: ["red"] };
    expect(validate(state, 1, ok)).toEqual({ ok: true });
    expectRejected(
      state,
      { ...ok, containers: [] },
      "seize exactly 1 container(s), from: harbor district",
    );
    expectRejected(
      state,
      { ...ok, containers: [{ color: "red", lot: null }] },
      "containers[0].lot must name the lot (0-4) of player 1's harbor district",
    );
    expectRejected(
      state,
      { ...ok, containers: [{ color: "red", lot: 7 }] },
      "containers[0].lot must be 0-4",
    );
    expectRejected(
      state,
      { ...ok, containers: [{ color: "red", lot: 1 }] },
      "player 1's harbor district has no red container in lot 1 left to seize",
    );
    expectRejected(
      state,
      { ...ok, paymentOrder: ["blue"] },
      "paymentOrder must list the seized colours",
    );
    expectRejected(state, { ...ok, paymentOrder: [] }, "paymentOrder must list the seized colours");
    expectRejected(state, { ...ok, extra: 1 }, 'unexpected field "extra"');
    expectRejected(state, { ...ok, containers: [{ color: "pink", lot: 3 }] }, "must be one of");
    expectRejected(state, { kind: "endTurn" }, "decision 1 is a seizure decision");
    expectRejected(state, { kind: "takeLoan", count: 1 }, "decision 1 is a seizure decision");
  });

  it("rejects a lot for a location without lots, and the same container twice", () => {
    const state = bare(owing(0, 2));
    giveScoring(state, 1, { red: 1, blue: 1 });
    const paused = startTurnOf1(state).state;
    const id = openId(paused);
    expectRejected(
      paused,
      {
        kind: "seizure",
        containers: [
          { color: "red", lot: 0 },
          { color: "blue", lot: null },
        ],
        paymentOrder: ["red", "blue"],
      },
      "containers[0].lot must be null: player 1's scoring area has no lots",
      id,
    );
    expectRejected(
      paused,
      {
        kind: "seizure",
        containers: [
          { color: "red", lot: null },
          { color: "red", lot: null },
        ],
        paymentOrder: ["red", "red"],
      },
      "containers[1]: player 1's scoring area has no red container left to seize",
      id,
    );
  });

  it("lets only the turn's own player repay: not the seizure's owner (pg. 17)", () => {
    const state = harborChoice();
    setCash(state, 0, 30);
    setLoans(state, 0, 1);
    expectRejected(
      state,
      { kind: "repayLoan", count: 1 },
      "you can repay loans only on your own turn, after paying interest (pg. 17)",
    );
  });

  it("lists every legal choice in seizureMoves, each accepted by validate", () => {
    const state = harborChoice();
    const moves = seizureMoves(state, 1);
    expect(moves).toMatchObject({ player: 0, defaulter: 1, locations: ["harbor"] });
    expect(moves?.choices.map((c) => c.containers[0])).toEqual([
      { color: "blue", lot: 1 },
      { color: "white", lot: 1 },
      { color: "red", lot: 3 },
    ]);
    for (const choice of moves?.choices ?? [])
      expect(validate(state, 1, choice)).toEqual({ ok: true });
    expect(seizureMoves(state, 0)).toBeNull();
  });

  it("is resolved purely, like every decision", () => {
    const state = harborChoice();
    const snapshot = structuredCloneJson(state);
    resolve(deepFreeze(structuredCloneJson(state)), 1, defaultChoice(state, 1), "player");
    expect(state).toEqual(snapshot);
  });
});

describe("interest and the game end (R-RULE-15)", () => {
  it("charges no interest after the game-end turn", () => {
    const state = owing(0, 2);
    state.turn.gameEndTriggered = true;
    const { state: after, events } = play(state, { kind: "endTurn" });
    expect(after.phase).toBe("finished");
    expect(eventTypes(events)).toEqual(["decisionResolved", "turnEnded", "gameFinished"]);
    expect(player(after, 1).loans).toBe(2);
  });
});

/**
 * Mirrors `InterestCorrect` in specs/BankAuction.tla: for loans L, cash in hand H and S seizable
 * containers, due = L; forced = H < L and L < 2; unpaid = L - H when short at the limit; the cash
 * lots gain due - unpaid; one forced loan; S' = S - min(unpaid, S). Beyond the spec: the hand ends
 * at H + 10 - due after a forced loan, at 0 after a default, else at H - due; the supply pays $10
 * per forced loan and never receives interest. The containers sit in one location and colour, or
 * across the ship and holding area, or in two colours (a seizure decision opens when the payment
 * order is a real choice; it is resolved with its timeout default).
 */
describe("cross-check with the spec's InterestCorrect", () => {
  type Layout = "holding" | "ship+holding" | "two colours";
  const layouts: Layout[] = ["holding", "ship+holding", "two colours"];
  const rows: [loans: number, hand: number, seizable: number, layout: Layout][] = [];
  for (const loans of [0, 1, 2]) {
    for (const hand of [0, 1, 2, 5]) {
      for (const seizable of [0, 1, 3]) rows.push([loans, hand, seizable, "holding"]);
    }
  }
  for (const layout of layouts.slice(1)) {
    for (const hand of [0, 1])
      for (const seizable of [1, 2, 3]) rows.push([2, hand, seizable, layout]);
  }

  /** Seizable containers of player 1 in the ship and holding area. */
  const seizableOf = (state: GameState): number =>
    Object.values(player(state, 1).ship.cargo).reduce((a, b) => a + b, 0) +
    Object.values(player(state, 1).holdingArea).reduce((a, b) => a + b, 0);
  const bankContainers = (state: GameState): number =>
    state.bank.containerLots.reduce((a, l) => a + Object.values(l).reduce((x, y) => x + y, 0), 0);

  it.each(rows)("loans %i, hand $%i, %i seizable, %s", (loans, hand, seizable, layout) => {
    const state = bare(owing(hand, loans));
    if (layout === "holding") {
      giveHolding(state, 1, { yellow: seizable } as Partial<ColorCounts>);
    } else {
      giveCargo(state, 1, layout === "two colours" ? { blue: 1 } : { yellow: 1 });
      giveHolding(state, 1, { yellow: seizable - 1 } as Partial<ColorCounts>);
    }
    const lotsBefore = state.bank.cashLots.reduce((a, b) => a + b, 0);
    const containersBefore = bankContainers(state);
    const supplyBefore = state.supply.cash;
    let { state: after } = startTurnOf1(state);
    if (after.openDecisions[0]?.kind === "seizure") {
      after = resolve(after, openId(after), defaultChoice(after, openId(after)), "player").state;
    }

    const due = loans;
    const short = hand < due;
    const forced = short && loans < 2;
    const unpaid = short && !forced ? due - hand : 0;
    const seized = Math.min(unpaid, seizable);
    expect(after.bank.cashLots.reduce((a, b) => a + b, 0) - lotsBefore).toBe(due - unpaid);
    expect(player(after, 1).loans).toBe(loans + (forced ? 1 : 0));
    expect(bankContainers(after) - containersBefore).toBe(seized);
    expect(seizableOf(after)).toBe(seizable - seized);
    expect(player(after, 1).cash).toBe(forced ? hand + 10 - due : short ? 0 : hand - due);
    expect(after.supply.cash - supplyBefore).toBe(forced ? -10 : 0);
    expect(after.openDecisions.map((d) => d.kind)).toEqual(["turn"]);
  });
});
