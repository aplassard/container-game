// Hostile input for the delivery auction choices (deliveryBid, runoffBid, seller), in the style of
// untrusted-bank.test.ts: validate, checkMove and resolve never throw anything but
// IllegalMoveError, reasons stay short, and nothing changes. Then garbage properties on auction
// states reached by random play, and the consistency of the move helpers with validate: what they
// offer is accepted, and just beyond it is rejected.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkMove } from "../src/decisions.js";
import {
  type Decision,
  deliveryBidMoves,
  type GameState,
  LOAN_AMOUNT,
  loansNeededFor,
  MAX_BID_AMOUNT,
  resolve,
  runoffBidMoves,
  sellerMoves,
  validate,
} from "../src/index.js";
import { snapshot } from "../src/untrusted.js";
import { playRandomGame, Rng, randomChoice } from "./driver.js";
import {
  deepFreeze,
  expectRejected,
  fixture,
  giveCargo,
  play,
  player,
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

/** Player 0 (of the 3-player fixture) has sailed 2 white containers to Container Island. */
function biddingState(): GameState {
  const state = fixture();
  player(state, 0).ship.location = "ocean";
  giveCargo(state, 0, { white: 2 });
  return play(state, { kind: "sail", to: "island" }).state;
}

function resolveAs(state: GameState, owner: number, choice: unknown): GameState {
  const decision = state.openDecisions.find((d) => d.player === owner && d.kind !== "roundClose");
  if (!decision) throw new Error(`no open decision for ${owner}`);
  return resolve(state, decision.id, choice, "player").state;
}

/** The sealed round's fixed close (R-AUC-7), as the server resolves it. */
function closeRound(state: GameState): GameState {
  return resolve(state, state.delivery?.closeDecision, { kind: "roundClose" }, "player").state;
}

function runoffState(): GameState {
  let state = biddingState();
  state = resolveAs(state, 1, { kind: "deliveryBid", amount: 4 });
  return closeRound(resolveAs(state, 2, { kind: "deliveryBid", amount: 4 }));
}

function sellerState(): GameState {
  let state = runoffState();
  state = resolveAs(state, 1, { kind: "runoffBid", amount: 1 });
  return closeRound(resolveAs(state, 2, { kind: "runoffBid", amount: 1 }));
}

function firstId(state: GameState): number {
  const [d] = state.openDecisions;
  if (!d) throw new Error("no open decision");
  return d.id;
}

/** Rejected without throwing, with a short reason, by validate and checkMove; state unchanged. */
function expectHostileRejected(state: GameState, choice: unknown, reason: string): void {
  const id = firstId(state);
  expect(() => checkMove(state, id, choice)).not.toThrow();
  const verdict = validate(state, id, choice);
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
  expectRejected(state, choice, reason, id);
}

for (const [kind, build] of [
  ["deliveryBid", biddingState],
  ["runoffBid", runoffState],
] as const) {
  describe(`hostile ${kind} choices`, () => {
    const ok = { kind, amount: 1 };
    const cases: [string, unknown, string][] = [
      ["a 1 MB kind", { kind: HUGE, amount: 1 }, `takes a {"kind": "${kind}"} choice`],
      ["a 1 MB amount", { ...ok, amount: HUGE }, "choice.amount must be a whole number"],
      ["a 1 MB key", JSON.parse(`{"kind":"${kind}","amount":1,"${HUGE}":1}`), "unexpected field"],
      ["a deep amount", { ...ok, amount: deepArray(200_000) }, "nested too deeply"],
      ["a huge amount list", { ...ok, amount: new Array(1_000_000).fill(1) }, "too large"],
      ["a revoked Proxy amount", { ...ok, amount: revokedProxy() }, "malformed choice"],
      ["a throwing getter", throwingGetter({ kind }, "amount"), "malformed choice"],
      ["a class instance", { ...ok, amount: new Date(0) }, "must be a plain object"],
      ["a BigInt amount", { ...ok, amount: 1n }, "not a JSON value"],
      ["NaN", { ...ok, amount: Number.NaN }, "whole number"],
      ["Infinity", { ...ok, amount: Number.POSITIVE_INFINITY }, "whole number"],
      ["an absurd amount", { ...ok, amount: 2 ** 53 }, "too large"],
      ["an amount just past the shape cap", { ...ok, amount: MAX_BID_AMOUNT + 1 }, "too large"],
      ["absurd loans", { ...ok, loans: 1e9 }, "choice.loans is too large"],
      ["a fractional loan", { ...ok, loans: 0.5 }, "choice.loans must be a whole number"],
      ["a seller's field", { ...ok, action: "buyout" }, 'unexpected field "action"'],
    ];
    for (const [name, choice, reason] of cases) {
      it(`rejects ${name}`, () => {
        expectHostileRejected(build(), choice, reason);
      });
    }

    it("accepts -0 as $0 and keeps the state plain JSON", () => {
      const state = build();
      const after = resolve(state, firstId(state), { kind, amount: -0 }, "player").state;
      expect(JSON.parse(JSON.stringify(after))).toEqual(after);
    });

    it("rejects a well-formed amount up to the shape cap by the rules, not by a crash", () => {
      expectHostileRejected(build(), { kind, amount: MAX_BID_AMOUNT }, "more than the $");
    });
  });
}

describe("hostile seller choices", () => {
  const ok = { kind: "seller", action: "accept", winner: 1 };
  const cases: [string, unknown, string][] = [
    ["a 1 MB kind", { kind: HUGE }, 'takes a {"kind": "seller"} choice'],
    ["a 1 MB action", { kind: "seller", action: HUGE }, "choice.action must be"],
    ["a 1 MB winner", { ...ok, winner: HUGE }, "choice.winner must be a whole number"],
    [
      "a 1 MB key",
      JSON.parse(`{"kind":"seller","action":"accept","${HUGE}":1}`),
      "unexpected field",
    ],
    ["a deep winner", { ...ok, winner: deepArray(200_000) }, "nested too deeply"],
    ["a revoked Proxy", { ...ok, winner: revokedProxy() }, "malformed choice"],
    [
      "a throwing getter",
      throwingGetter({ kind: "seller", action: "accept" }, "winner"),
      "malformed choice",
    ],
    ["a BigInt winner", { ...ok, winner: 1n }, "not a JSON value"],
    ["an absurd winner", { ...ok, winner: 2 ** 40 }, "too large"],
    ["a winner who is no player", { ...ok, winner: 9 }, "player 9 did not make the highest bid"],
    ["an absurd buyout loan", { kind: "seller", action: "buyout", loans: 1e9 }, "too large"],
    ["a bid amount", { ...ok, amount: 3 }, 'unexpected field "amount"'],
    [
      "a 1 MB loan count on an accept",
      { ...ok, loans: HUGE },
      "choice.loans must be a whole number",
    ],
    ["an absurd accept loan", { ...ok, loans: 1e9 }, "choice.loans is too large"],
    ["a BigInt accept loan", { ...ok, loans: 1n }, "not a JSON value"],
    ["too many accept loans", { ...ok, loans: 3 }, "at most 2 more"],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name}`, () => {
      expectHostileRejected(sellerState(), choice, reason);
    });
  }

  it("keeps the largest legal seller choice tiny", () => {
    expect(snapshot({ kind: "seller", action: "buyout", loans: 2 }).ok).toBe(true);
    expect(snapshot({ kind: "seller", action: "accept", winner: 4, loans: 2 }).ok).toBe(true);
  });
});

/** States with open delivery decisions from random play: bidding, runoff and seller decision. */
const DELIVERY_STATES: GameState[] = (() => {
  const found: GameState[] = [];
  const perPhase = new Map<string, number>();
  for (let seed = 0; seed < 40 && found.length < 36; seed++) {
    const players = (3 + (seed % 3)) as 3 | 4 | 5;
    playRandomGame(
      { players, length: "short", seed: seed + 500 },
      seed,
      600,
      (step) => {
        const phase = step.before.delivery?.phase;
        const tied = (step.before.delivery?.finalists.length ?? 0) > 1 ? ":tied" : "";
        const key = `${phase}${tied}`;
        if (phase && (perPhase.get(key) ?? 0) < 12) {
          perPhase.set(key, (perPhase.get(key) ?? 0) + 1);
          found.push(deepFreeze(structuredCloneJson(step.before)));
        }
        return resolve(step.before, step.decisionId, step.choice, "player").state;
      },
      { loans: seed % 2 === 0 },
    );
  }
  return found;
})();

const deliveryStateArb = fc.constantFrom(...DELIVERY_STATES);

/** validate never throws; a rejected choice makes resolve throw; nothing is ever mutated. */
function checkUntrusted(state: GameState, decisionId: unknown, choice: unknown): void {
  const before = JSON.stringify(state);
  const strict = checkMove(state, decisionId, choice);
  const verdict = validate(state, decisionId, choice);
  expect(verdict.ok).toBe(strict.ok);
  if (verdict.ok) {
    resolve(state, decisionId, choice, "player");
  } else {
    expect(verdict.reason.length).toBeGreaterThan(0);
    expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
    expect(() => resolve(state, decisionId, choice, "player")).toThrow();
  }
  expect(JSON.stringify(state)).toBe(before);
}

/** Replaces the value at a random path of a JSON value. */
function mutate(value: unknown, path: number[], replacement: unknown): unknown {
  if (path.length === 0 || typeof value !== "object" || value === null) return replacement;
  const [step = 0, ...rest] = path;
  if (Array.isArray(value)) {
    if (value.length === 0) return replacement;
    const i = step % value.length;
    return value.map((item, j) => (j === i ? mutate(item, rest, replacement) : item));
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return replacement;
  const key = keys[step % keys.length] as string;
  return { ...value, [key]: mutate((value as Record<string, unknown>)[key], rest, replacement) };
}

describe("garbage on delivery auction decisions", () => {
  it("reaches every phase, a surviving tie included", () => {
    const keys = new Set(
      DELIVERY_STATES.map(
        (s) => `${s.delivery?.phase}${(s.delivery?.finalists.length ?? 0) > 1 ? ":tied" : ""}`,
      ),
    );
    expect([...keys].sort()).toEqual([
      "bidding",
      "runoff",
      "sellerDecision",
      "sellerDecision:tied",
    ]);
  });

  it("random JSON and auction-shaped objects never crash validate", () => {
    const shaped = fc.record(
      {
        kind: fc.oneof(
          fc.constantFrom("deliveryBid", "runoffBid", "seller", "takeLoan", "repayLoan", "endTurn"),
          fc.jsonValue(),
        ),
        amount: fc.oneof(fc.integer({ min: -3, max: 80 }), fc.jsonValue()),
        loans: fc.oneof(fc.integer({ min: -1, max: 3 }), fc.jsonValue()),
        action: fc.oneof(fc.constantFrom("accept", "buyout", "pass"), fc.jsonValue()),
        winner: fc.oneof(fc.integer({ min: -1, max: 6 }), fc.jsonValue()),
        count: fc.jsonValue(),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(
        deliveryStateArb,
        fc.nat(),
        fc.oneof(fc.jsonValue(), shaped),
        (state, pick, choice) => {
          const d = state.openDecisions[pick % state.openDecisions.length] as Decision;
          checkUntrusted(state, d.id, choice);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("legal choices with one field replaced by garbage never crash validate", () => {
    fc.assert(
      fc.property(
        deliveryStateArb,
        fc.integer(),
        fc.array(fc.nat(), { maxLength: 3 }),
        fc.oneof(
          fc.jsonValue(),
          fc.constantFrom(-1, 0.5, 1e9, Number.NaN, 2, 3, "accept", "buyout", null, [], {}, true),
        ),
        (state, seed, path, replacement) => {
          const { decisionId, choice } = randomChoice(state, new Rng(seed));
          checkUntrusted(state, decisionId, mutate(choice, path, replacement));
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe("move helpers agree with validate (excluded choices are rejected)", () => {
  it("bids: 0..maxAmount with the loans it needs are legal; beyond is not", () => {
    let checked = 0;
    for (const state of DELIVERY_STATES) {
      for (const d of state.openDecisions) {
        if (d.kind !== "deliveryBid" && d.kind !== "runoffBid") continue;
        const moves =
          d.kind === "deliveryBid"
            ? deliveryBidMoves(state, d.id, d.player)
            : runoffBidMoves(state, d.id, d.player);
        if (!moves) throw new Error("no helper output for an open bid decision");
        const at = (amount: number, loans: number) => ({
          kind: d.kind,
          amount,
          ...(loans > 0 ? { loans } : {}),
        });
        const max = moves.maxAmount;
        expect(max).toBe(moves.cash + LOAN_AMOUNT * moves.loans.available);
        for (const amount of [0, moves.cash, max]) {
          expect(validate(state, d.id, at(amount, loansNeededFor(moves.cash, amount))).ok).toBe(
            true,
          );
        }
        expect(validate(state, d.id, moves.default).ok).toBe(true);
        // Above the maximum, even with every loan; more loans than available; short of loans.
        expect(validate(state, d.id, at(max + 1, moves.loans.available)).ok).toBe(false);
        expect(validate(state, d.id, at(0, moves.loans.available + 1)).ok).toBe(false);
        expect(validate(state, d.id, at(moves.cash + 1, 0)).ok).toBe(false);
        // Nobody else gets a perspective on this decision.
        for (const p of state.players) {
          if (p.id === d.player) continue;
          expect(deliveryBidMoves(state, d.id, p.id)).toBeNull();
          expect(runoffBidMoves(state, d.id, p.id)).toBeNull();
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("seller: finalists accepted, others rejected; missing winner when tied; buyout iff offered", () => {
    let checked = 0;
    for (const state of DELIVERY_STATES) {
      const d = state.openDecisions.find((x) => x.kind === "sellerDecision");
      if (!d) continue;
      const moves = sellerMoves(state, d.id, d.player);
      if (!moves) throw new Error("no helper output for an open seller decision");
      expect(validate(state, d.id, moves.default).ok).toBe(true);
      for (const p of state.players) {
        const choice = { kind: "seller", action: "accept", winner: p.id };
        expect(validate(state, d.id, choice).ok).toBe(moves.accept.winners.includes(p.id));
      }
      expect(validate(state, d.id, { kind: "seller", action: "accept" }).ok).toBe(
        !moves.accept.winnerRequired,
      );
      const buyout = (loans: number) => ({
        kind: "seller",
        action: "buyout",
        ...(loans > 0 ? { loans } : {}),
      });
      if (moves.buyout) {
        expect(validate(state, d.id, buyout(moves.buyout.loansNeeded)).ok).toBe(true);
        if (moves.buyout.loansNeeded > 0) {
          expect(validate(state, d.id, buyout(moves.buyout.loansNeeded - 1)).ok).toBe(false);
        }
      } else {
        for (let loans = 0; loans <= moves.loans.available; loans++) {
          expect(validate(state, d.id, buyout(loans)).ok).toBe(false);
        }
      }
      for (const p of state.players) {
        if (p.id !== d.player) expect(sellerMoves(state, d.id, p.id)).toBeNull();
      }
      checked += 1;
    }
    expect(checked).toBeGreaterThan(10);
  });
});
