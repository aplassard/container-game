// Hostile input for the loan moves (takeLoan, repayLoan, `loans` on payments) and seizure choices,
// in the style of untrusted.test.ts: validate, checkMove and resolve never throw anything but
// IllegalMoveError, reasons stay short, and nothing changes.

import { describe, expect, it } from "vitest";
import { checkMove } from "../src/decisions.js";
import { type GameState, resolve, seizureMoves, validate } from "../src/index.js";
import {
  expectRejected,
  fixture,
  giveHarborLots,
  giveScoring,
  harbor,
  openId,
  play,
  setBuildings,
  setCash,
  setLoans,
} from "./fixtures.js";

const REASON_BOUND = 300;
const HUGE = "z".repeat(1_000_000);

function deepArray(depth: number): unknown {
  return JSON.parse("[".repeat(depth) + "]".repeat(depth));
}

function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

function throwingGetter(kind: string, key: string): object {
  return Object.defineProperty({ kind }, key, {
    enumerable: true,
    get(): never {
      throw new Error("getter");
    },
  });
}

/**
 * Player 1 defaults on 2 loans with a red and a blue container in its scoring area and a choice
 * in its harbor district; player 0 owns the open seizure decision.
 */
function seizureState(): GameState {
  const state = fixture();
  setCash(state, 1, 0);
  setLoans(state, 1, 2);
  setBuildings(state, 1, ["green"], 3);
  giveScoring(state, 1, { red: 1, blue: 1 });
  giveHarborLots(state, 1, harbor({ 0: { white: 1 }, 2: { yellow: 1 } }));
  return play(state, { kind: "endTurn" }).state;
}

/** Rejected without throwing, with a short reason, by validate and checkMove; state unchanged. */
function expectHostileRejected(state: GameState, choice: unknown, reason?: string): void {
  const id = openId(state);
  expect(() => checkMove(state, id, choice)).not.toThrow();
  const verdict = validate(state, id, choice);
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
  if (reason) expectRejected(state, choice, reason);
}

describe("hostile loan moves", () => {
  const cases: [string, unknown, string][] = [
    ["a 1 MB count", { kind: "takeLoan", count: HUGE }, "choice.count must be a whole number"],
    ["a huge count", { kind: "repayLoan", count: 1e300 }, "choice.count is too large"],
    ["a negative count", { kind: "takeLoan", count: -1 }, "must not be negative"],
    ["-0 as the count", { kind: "takeLoan", count: -0 }, "choice.count must be at least 1"],
    ["a BigInt count", { kind: "repayLoan", count: 1n }, "not a JSON value"],
    ["a deep count", { kind: "takeLoan", count: deepArray(100_000) }, "nested too deeply"],
    ["a 1 MB key", JSON.parse(`{"kind":"takeLoan","count":1,"${HUGE}":1}`), "unexpected field"],
    [
      "a revoked Proxy as the count",
      { kind: "takeLoan", count: revokedProxy() },
      "malformed choice",
    ],
    ["a throwing getter on count", throwingGetter("repayLoan", "count"), "malformed choice"],
    [
      "a 1 MB loans on a payment",
      { kind: "build", building: "warehouse", loans: HUGE },
      "choice.loans must be a whole number",
    ],
    [
      "a throwing getter on loans",
      Object.defineProperty({ kind: "build", building: "warehouse" }, "loans", {
        enumerable: true,
        get(): never {
          throw new Error("getter");
        },
      }),
      "malformed choice",
    ],
    [
      "a deep loans in an anchor purchase",
      {
        kind: "sail",
        to: { harbor: 1 },
        purchase: { bought: harbor(), loans: deepArray(100_000) },
      },
      "nested too deeply",
    ],
    [
      "loans on a free loan move",
      { kind: "takeLoan", count: 1, loans: 1 },
      'unexpected field "loans"',
    ],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(fixture(), choice, reason);
    });
  }

  it("takes a well-formed loan whose fields were read once", () => {
    let reads = 0;
    const choice = {
      kind: "takeLoan",
      get count(): number {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return 1;
      },
    };
    const { state } = resolve(fixture(), 0, choice, "player");
    expect(state.players[0]?.loans).toBe(1);
    expect(reads).toBe(1);
  });
});

describe("hostile seizure choices", () => {
  const ok = { color: "red", lot: null };
  // biome-ignore lint/suspicious/noSparseArray: the hole is the point of the test
  const holey = [, ok];
  const cases: [string, unknown, string][] = [
    [
      "a 1 MB colour",
      { kind: "seizure", containers: [{ color: HUGE, lot: null }], paymentOrder: [] },
      "must be one of",
    ],
    [
      "a 1 MB lot",
      { kind: "seizure", containers: [{ color: "red", lot: HUGE }], paymentOrder: [] },
      "lot must be a whole number",
    ],
    [
      "a 1 MB payment colour",
      { kind: "seizure", containers: [ok, ok], paymentOrder: [HUGE, "red"] },
      "must be one of",
    ],
    [
      "a 1 MB key",
      JSON.parse(`{"kind":"seizure","containers":[],"paymentOrder":[],"${HUGE}":1}`),
      "unexpected field",
    ],
    ["a 1 MB kind", { kind: HUGE }, "it takes a"],
    [
      "a deep containers list",
      { kind: "seizure", containers: deepArray(200_000), paymentOrder: [] },
      "nested too deeply",
    ],
    [
      "a huge containers list",
      { kind: "seizure", containers: new Array(1_000_000).fill(ok), paymentOrder: [] },
      "too large",
    ],
    [
      "too many containers",
      { kind: "seizure", containers: [ok, ok, ok], paymentOrder: ["red", "red", "red"] },
      "choice.containers has more than 2 entries",
    ],
    [
      "too many payment colours",
      { kind: "seizure", containers: [ok, ok], paymentOrder: ["red", "red", "red"] },
      "choice.paymentOrder has more than 2 entries",
    ],
    [
      "a hole in containers",
      { kind: "seizure", containers: holey, paymentOrder: [] },
      "hole at index 0",
    ],
    [
      "a revoked Proxy container",
      { kind: "seizure", containers: [revokedProxy()], paymentOrder: [] },
      "malformed choice",
    ],
    ["a throwing getter", throwingGetter("seizure", "containers"), "malformed choice"],
    [
      "a class instance container",
      { kind: "seizure", containers: [new Date(0)], paymentOrder: [] },
      "must be a plain object",
    ],
    [
      "a BigInt lot",
      { kind: "seizure", containers: [{ color: "red", lot: 1n }], paymentOrder: [] },
      "not a JSON value",
    ],
    [
      "a string as containers",
      { kind: "seizure", containers: "red", paymentOrder: [] },
      "must be an array",
    ],
    ["containers missing", { kind: "seizure", paymentOrder: [] }, "choice.containers is missing"],
    ["a turn move", { kind: "build", building: "warehouse" }, "is a seizure decision"],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(seizureState(), choice, reason);
    });
  }

  it("accepts every legal choice, all far inside the snapshot caps", () => {
    const state = seizureState();
    const moves = seizureMoves(state, openId(state));
    expect(moves?.locations).toEqual(["scoringArea", "scoringArea"]);
    expect(moves?.choices.length).toBeGreaterThan(1);
    for (const choice of moves?.choices ?? []) {
      expect(checkMove(state, openId(state), choice).ok).toBe(true);
    }
  });

  it("normalizes a -0 lot to 0", () => {
    // A harbor-district choice: player 1 with a white in lot 0 and a yellow in lot 2 only.
    const state = fixture();
    setCash(state, 1, 1);
    setLoans(state, 1, 2);
    setBuildings(state, 1, ["green"], 3);
    giveHarborLots(state, 1, harbor({ 0: { white: 1 }, 2: { yellow: 1 } }));
    const paused = play(state, { kind: "endTurn" }).state;
    const { state: after } = play(paused, {
      kind: "seizure",
      containers: [{ color: "white", lot: -0 }],
      paymentOrder: ["white"],
    });
    expect(JSON.parse(JSON.stringify(after))).toEqual(after);
    expect(after.players[1]?.harborLots).toEqual(harbor({ 2: { yellow: 1 } }));
  });
});

/** An object with `n` extra keys besides `base`, each holding a number. */
function wide(base: Record<string, unknown>, n: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (let i = 0; i < n; i++) out[`k${i}`] = i;
  return out;
}

/** `outer` arrays (or objects) of `inner` small objects: no single one is near a cap. */
function nested(outer: number, inner: number): unknown[] {
  return Array.from({ length: outer }, () => wide({}, inner));
}

describe("the snapshot node budget (2000 values per choice)", () => {
  const cases: [string, () => GameState, (n: number) => unknown][] = [
    ["a turn choice with many keys", fixture, (n) => wide({ kind: "endTurn" }, n)],
    [
      "a seizure choice with many keys",
      seizureState,
      (n) => wide({ kind: "seizure", containers: [], paymentOrder: [] }, n),
    ],
  ];
  for (const [name, make, choice] of cases) {
    it(`rejects ${name} over the budget as too large, and under it for its shape`, () => {
      const state = make();
      expectHostileRejected(state, choice(2001), "choice is too large");
      // Just under the budget the snapshot succeeds and the shape check names the stray field.
      expectHostileRejected(state, choice(1990), 'unexpected field "k0"');
    });
  }

  it("counts values across the whole choice, not per object or array", () => {
    // 45 objects of 45 keys: every array and object is far below 2000, the total is over it.
    expectHostileRejected(
      fixture(),
      { kind: "reprice", district: "factory", lots: nested(45, 45) },
      "choice is too large",
    );
    expectHostileRejected(
      seizureState(),
      { kind: "seizure", containers: nested(45, 45), paymentOrder: [] },
      "choice is too large",
    );
    // The same shape with a smaller total gets past the snapshot to the shape check.
    expectHostileRejected(
      seizureState(),
      { kind: "seizure", containers: nested(40, 45), paymentOrder: [] },
      "choice.containers has more than 2 entries",
    );
  });
});
