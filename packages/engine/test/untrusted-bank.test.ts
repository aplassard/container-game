// Hostile input for the Bank auction choices (Call Bank, returnPlacement, bankPlacement), in the
// style of untrusted.test.ts: validate, checkMove and resolve never throw anything but
// IllegalMoveError, reasons stay short, and nothing changes. Also: the largest legal choice of
// each kind is far inside the snapshot caps (untrusted.ts: depth 8, 2000 values), and the
// `loans` field rides only on a cash bid.

import { describe, expect, it } from "vitest";
import { checkMove } from "../src/decisions.js";
import {
  defaultChoice,
  type FactoryLots,
  type GameState,
  type HarborLots,
  validate,
} from "../src/index.js";
import { snapshot } from "../src/untrusted.js";
import {
  expectRejected,
  factory,
  fixture,
  giveFactoryLots,
  giveHarborLots,
  harbor,
  openId,
  placeContainerBid,
  play,
  player,
  setBuildings,
  structuredCloneJson,
} from "./fixtures.js";

const REASON_BOUND = 300;
const HUGE = "q".repeat(1_000_000);

function deepArray(depth: number): unknown {
  return JSON.parse("[".repeat(depth) + "]".repeat(depth));
}

function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function throwingGetter(base: Record<string, unknown>, key: string): object {
  return Object.defineProperty({ ...base }, key, {
    enumerable: true,
    get(): never {
      throw new Error("getter");
    },
  });
}

/** Rejected without throwing, with a short reason, by validate and checkMove; state unchanged. */
function expectHostileRejected(state: GameState, choice: unknown, reason: string): void {
  const id = openId(state);
  expect(() => checkMove(state, id, choice)).not.toThrow();
  const verdict = validate(state, id, choice);
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
  expectRejected(state, choice, reason);
}

/** Full storage: 4 factories (8 containers) and 5 warehouses (5 containers), every lot used. */
const FULL_FACTORY = (): FactoryLots =>
  factory({ 0: { red: 2 }, 1: { green: 2 }, 2: { yellow: 2 }, 3: { blue: 2 } });
const FULL_HARBOR = (): HarborLots =>
  harbor({ 0: { white: 1 }, 1: { white: 1 }, 2: { red: 1 }, 3: { green: 1 }, 4: { blue: 1 } });

function fullBoard(state: GameState, id: number): GameState {
  setBuildings(state, id, ["red", "green", "yellow", "blue"], 5);
  giveFactoryLots(state, id, FULL_FACTORY());
  giveHarborLots(state, id, FULL_HARBOR());
  return state;
}

/** Player 1 was outbid on cash lot I in player 2's turn; its returnPlacement is open. */
function returnState(): GameState {
  const state = fixture();
  setBuildings(state, 1, ["green"], 2);
  giveHarborLots(state, 1, harbor({ 0: { red: 1 } }));
  setBuildings(state, 2, ["blue"], 2);
  giveHarborLots(state, 2, harbor({ 1: { white: 1 }, 2: { white: 1 } }));
  placeContainerBid(state, 1, 0, {
    factory: factory({ 1: { green: 1 } }),
    harbor: harbor({ 0: { red: 1 } }),
  });
  state.turn.activePlayer = 2;
  state.openDecisions = [{ id: 0, kind: "turn", player: 2 }];
  return play(state, {
    kind: "callBank",
    lotKind: "cash",
    lot: 0,
    containers: {
      factory: factory({ 1: { blue: 1 } }),
      harbor: harbor({ 1: { white: 1 }, 2: { white: 1 } }),
    },
  }).state;
}

/** Player 1, at its turn start, wins a 13-container bid of 5 colours: bankPlacement is open. */
function placementState(): GameState {
  const state = fullBoard(fixture(), 1);
  placeContainerBid(state, 1, 2, { factory: FULL_FACTORY(), harbor: FULL_HARBOR() });
  return play(state, { kind: "endTurn" }).state;
}

describe("hostile Call Bank choices", () => {
  const cash = { kind: "callBank", lotKind: "container", lot: 0, cash: 1 };
  const containers = { factory: factory({ 1: { red: 1 } }) };
  const bid = { kind: "callBank", lotKind: "cash", lot: 0, containers };
  // biome-ignore lint/suspicious/noSparseArray: the hole is the point of the test
  const holey = [, {}, {}, {}];
  const cases: [string, unknown, string][] = [
    ["a 1 MB lot kind", { ...cash, lotKind: HUGE }, "choice.lotKind must be"],
    ["a 1 MB lot", { ...cash, lot: HUGE }, "choice.lot must be 0, 1 or 2"],
    ["a 1 MB cash amount", { ...cash, cash: HUGE }, "choice.cash must be a whole number"],
    [
      "a 1 MB key",
      JSON.parse(`{"kind":"callBank","lotKind":"container","lot":0,"cash":1,"${HUGE}":1}`),
      "unexpected field",
    ],
    [
      "a 1 MB colour key in a tile lot",
      { ...bid, containers: { factory: [{ [HUGE]: 1 }, {}, {}, {}] } },
      "unexpected field",
    ],
    [
      "a deep containers value",
      { ...bid, containers: { factory: deepArray(200_000) } },
      "nested too deeply",
    ],
    [
      "a huge lot list",
      { ...bid, containers: { factory: new Array(1_000_000).fill({}) } },
      "too large",
    ],
    ["a hole in the tile lots", { ...bid, containers: { factory: holey } }, "hole at index 0"],
    ["a revoked Proxy as containers", { ...bid, containers: revokedProxy() }, "malformed choice"],
    ["a throwing getter", throwingGetter(cash, "cash"), "malformed choice"],
    ["a class instance lot", { ...cash, lot: new Date(0) }, "must be a plain object"],
    ["a BigInt cash amount", { ...cash, cash: 1n }, "not a JSON value"],
    [
      "a BigInt in a tile lot",
      { ...bid, containers: { harbor: [{ red: 1n }] } },
      "not a JSON value",
    ],
    ["a ship district", { ...bid, containers: { ship: { red: 1 } } }, "unexpected field"],
    ["a lot of 3", { ...cash, lot: 3 }, "choice.lot must be 0, 1 or 2"],
    ["a fractional bid", { ...cash, cash: 1.5 }, "whole number"],
    ["a negative bid", { ...cash, cash: -1 }, "must not be negative"],
    ["cash missing", { kind: "callBank", lotKind: "container", lot: 0 }, "choice.cash is missing"],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(fixture(), choice, reason);
    });
  }

  it("accepts the largest legal container bid: all 13 containers of both districts", () => {
    const state = fullBoard(fixture(), 0);
    const choice = {
      kind: "callBank",
      lotKind: "cash",
      lot: 1,
      containers: { factory: FULL_FACTORY(), harbor: FULL_HARBOR() },
    };
    expect(snapshot(choice).ok).toBe(true);
    expect(checkMove(state, 0, choice).ok).toBe(true);
    const after = play(state, choice).state;
    expect(player(after, 0).reserveTokens).toEqual({
      factory: [2, 2, 2, 2],
      harbor: [1, 1, 1, 1, 1],
    });
  });

  it("keeps even the largest well-formed tile, every colour key in every lot, inside the caps", () => {
    const full = { red: 9, yellow: 9, green: 9, blue: 9, white: 9 };
    const choice = {
      kind: "callBank",
      lotKind: "cash",
      lot: 1,
      containers: { factory: Array(4).fill(full), harbor: Array(5).fill(full) },
    };
    // 6 + 1 + 2 + 9 * 6 = 63 values at depth 4: rejected by the rules, not by the snapshot.
    expect(snapshot(choice).ok).toBe(true);
    expectRejected(fixture(), choice, "your factory $1 lot has 0 red");
  });

  it("takes loans on a cash bid only: a container bid pays nothing (R-AUC-6)", () => {
    const state = fixture();
    for (const loans of [0, 1, 2]) {
      expect(validate(state, 0, { ...cash, loans })).toEqual({ ok: true });
    }
    expectRejected(
      state,
      { ...cash, loans: 3 },
      "loans: you have 0 loan(s), so you may take at most 2 more",
    );
    for (const loans of [0, 1])
      expectRejected(state, { ...bid, loans }, 'unexpected field "loans"');
  });
});

describe("hostile returnPlacement choices", () => {
  const placement = { factory: factory({ 1: { green: 1 } }), harbor: harbor({ 0: { red: 1 } }) };
  const ok = { kind: "returnPlacement", placement };
  const cases: [string, unknown, string][] = [
    ["a 1 MB kind", { kind: HUGE }, 'it takes a {"kind": "returnPlacement"} choice'],
    [
      "a 1 MB key",
      JSON.parse(`{"kind":"returnPlacement","placement":{},"${HUGE}":1}`),
      "unexpected field",
    ],
    [
      "a 1 MB colour key",
      { ...ok, placement: { harbor: [{ [HUGE]: 1 }, {}, {}, {}, {}] } },
      "unexpected field",
    ],
    ["a deep placement", { ...ok, placement: deepArray(200_000) }, "nested too deeply"],
    [
      "a huge lot list",
      { ...ok, placement: { harbor: new Array(1_000_000).fill({}) } },
      "too large",
    ],
    // biome-ignore lint/suspicious/noSparseArray: the hole is the point of the test
    ["a hole", { ...ok, placement: { factory: [, {}, {}, {}] } }, "hole at index 0"],
    ["a revoked Proxy", { ...ok, placement: revokedProxy() }, "malformed choice"],
    [
      "a throwing getter",
      throwingGetter({ kind: "returnPlacement" }, "placement"),
      "malformed choice",
    ],
    ["a class instance", { ...ok, placement: new Date(0) }, "must be a plain object"],
    ["a BigInt count", { ...ok, placement: { factory: [{ red: 1n }] } }, "not a JSON value"],
    ["placement missing", { kind: "returnPlacement" }, "choice.placement is missing"],
    ["a turn move", { kind: "endTurn" }, "is a returnPlacement decision"],
    ["a repaid loan", { kind: "repayLoan", count: 1 }, "is a returnPlacement decision"],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(returnState(), choice, reason);
    });
  }

  it("accepts the default and a re-placement, with -0 counts normalized", () => {
    const state = returnState();
    const id = openId(state);
    expect(checkMove(state, id, defaultChoice(state, id)).ok).toBe(true);
    const moved = structuredCloneJson(placement);
    moved.factory = factory({ 3: { green: 1 } });
    (moved.factory[0] as { green: number }).green = -0;
    const after = play(state, { kind: "returnPlacement", placement: moved }).state;
    expect(player(after, 1).factoryLots[3].green).toBe(1);
    expect(JSON.parse(JSON.stringify(after))).toEqual(after);
  });
});

describe("hostile bankPlacement choices", () => {
  const cases: [string, unknown, string][] = [
    ["a 1 MB kind", { kind: HUGE }, 'it takes a {"kind": "bankPlacement"} choice'],
    ["a 1 MB colour", { kind: "bankPlacement", paymentOrder: [HUGE] }, "must be one of"],
    [
      "a 1 MB key",
      JSON.parse(`{"kind":"bankPlacement","paymentOrder":[],"${HUGE}":1}`),
      "unexpected field",
    ],
    [
      "a deep order",
      { kind: "bankPlacement", paymentOrder: deepArray(200_000) },
      "nested too deeply",
    ],
    [
      "a huge order",
      { kind: "bankPlacement", paymentOrder: new Array(1_000_000).fill("red") },
      "too large",
    ],
    [
      "more colours than any bid holds",
      { kind: "bankPlacement", paymentOrder: new Array(14).fill("red") },
      "choice.paymentOrder has more than 13 entries",
    ],
    // biome-ignore lint/suspicious/noSparseArray: the hole is the point of the test
    ["a hole", { kind: "bankPlacement", paymentOrder: [, "red"] }, "hole at index 0"],
    [
      "a revoked Proxy",
      { kind: "bankPlacement", paymentOrder: revokedProxy() },
      "malformed choice",
    ],
    [
      "a throwing getter",
      throwingGetter({ kind: "bankPlacement" }, "paymentOrder"),
      "malformed choice",
    ],
    [
      "a class instance",
      { kind: "bankPlacement", paymentOrder: new Date(0) },
      "must be a plain object",
    ],
    ["a BigInt colour", { kind: "bankPlacement", paymentOrder: [1n] }, "not a JSON value"],
    ["a string order", { kind: "bankPlacement", paymentOrder: "red" }, "must be an array"],
    ["a turn move", { kind: "endTurn" }, "is a bankPlacement decision"],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(placementState(), choice, reason);
    });
  }

  it("accepts the largest legal choice: 13 colours, far inside the snapshot caps", () => {
    const state = placementState();
    const id = openId(state);
    const choice = defaultChoice(state, id);
    expect(choice).toMatchObject({ kind: "bankPlacement" });
    if (choice.kind !== "bankPlacement") return;
    expect(choice.paymentOrder).toHaveLength(13);
    expect(snapshot(choice).ok).toBe(true);
    const reversed = { kind: "bankPlacement", paymentOrder: [...choice.paymentOrder].reverse() };
    expect(checkMove(state, id, reversed).ok).toBe(true);
    expect(play(state, reversed).state.openDecisions.map((d) => d.kind)).toEqual(["turn"]);
  });
});
