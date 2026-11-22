import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkMove } from "../src/decisions.js";
import { type GameState, resolve, validate } from "../src/index.js";
import { configArb, seedArb } from "./arbitraries.js";
import { everyCandidateChoice, playRandomGame, Rng, randomChoice } from "./driver.js";
import { deepFreeze, structuredCloneJson } from "./fixtures.js";

/** Some mid-game states, reached by random play. */
const STATES: GameState[] = fc
  .sample(fc.tuple(configArb, seedArb, fc.integer({ min: 0, max: 120 })), { numRuns: 12, seed: 7 })
  .map(([config, seed, steps]) => deepFreeze(playRandomGame(config, seed, steps).state))
  .filter((s) => s.phase === "playing");

const stateArb = fc.constantFrom(...STATES);

/** States with an open seizure decision, reached by random play (borrowers default). */
const SEIZURE_STATES: GameState[] = (() => {
  const found: GameState[] = [];
  for (let seed = 0; found.length < 8 && seed < 200; seed++) {
    let taken = false;
    playRandomGame(
      { players: (3 + (seed % 3)) as 3 | 4 | 5, length: "short", seed },
      seed,
      400,
      (step) => {
        const next = resolve(step.before, step.decisionId, step.choice, "player").state;
        // The first seizure of each game, so the states come from different games.
        if (!taken && next.openDecisions[0]?.kind === "seizure") {
          taken = true;
          found.push(deepFreeze(structuredCloneJson(next)));
        }
        return next;
      },
    );
  }
  return found;
})();

const seizureStateArb = fc.constantFrom(...SEIZURE_STATES);

/**
 * States from random play with an open returnPlacement or bankPlacement decision (in play and in
 * the game-end sequence), and turn states where Call Bank is offered with an auction active.
 */
const { BANK_STATES, CALL_BANK_STATES } = (() => {
  const bank: GameState[] = [];
  const callBank: GameState[] = [];
  const perKey = new Map<string, number>();
  for (let seed = 0; seed < 60 && (bank.length < 10 || callBank.length < 8); seed++) {
    const players = (3 + (seed % 3)) as 3 | 4 | 5;
    playRandomGame({ players, length: "short", seed }, seed, 1500, (step) => {
      const { before } = step;
      const kind = before.openDecisions[0]?.kind ?? "";
      const key = `${kind}:${before.phase}`;
      if ((kind === "returnPlacement" || kind === "bankPlacement") && (perKey.get(key) ?? 0) < 4) {
        perKey.set(key, (perKey.get(key) ?? 0) + 1);
        bank.push(deepFreeze(structuredCloneJson(before)));
      }
      if (
        kind === "turn" &&
        before.bank.auctions.length > 0 &&
        callBank.length < 8 &&
        step.choice.kind === "callBank"
      ) {
        callBank.push(deepFreeze(structuredCloneJson(before)));
      }
      return resolve(before, step.decisionId, step.choice, "player").state;
    });
  }
  return { BANK_STATES: bank, CALL_BANK_STATES: callBank };
})();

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

/** validate never throws; a rejected choice makes resolve throw; nothing is ever mutated. */
function checkUntrusted(state: GameState, decisionId: unknown, choice: unknown): void {
  const before = JSON.stringify(state);
  // The strict entry point: an engine exception fails the test instead of becoming a rejection.
  const strict = checkMove(state, decisionId, choice);
  const verdict = validate(state, decisionId, choice);
  expect(verdict.ok).toBe(strict.ok);
  expect(typeof verdict.ok).toBe("boolean");
  if (verdict.ok) {
    resolve(state, decisionId, choice, "player");
  } else {
    expect(verdict.reason.length).toBeGreaterThan(0);
    expect(() => resolve(state, decisionId, choice, "player")).toThrow();
  }
  expect(JSON.stringify(state)).toBe(before);
}

describe("untrusted choices", () => {
  it("random JSON never crashes validate or changes state", () => {
    expect(STATES.length).toBeGreaterThan(5);
    fc.assert(
      fc.property(stateArb, fc.jsonValue(), fc.boolean(), (state, choice, rightId) => {
        checkUntrusted(state, rightId ? state.openDecisions[0]?.id : 0, choice);
      }),
      { numRuns: 2000 },
    );
  });

  it("random objects with a turn kind never crash validate", () => {
    const kinds = [
      "build",
      "produce",
      "factoryPurchase",
      "harborPurchase",
      "reprice",
      "sail",
      "endTurn",
      "callBank",
      "takeLoan",
      "repayLoan",
      "seizure",
      "deliveryBid",
      "returnPlacement",
      "bankPlacement",
    ];
    fc.assert(
      fc.property(
        stateArb,
        fc.constantFrom(...kinds),
        fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue()),
        (state, kind, rest) => {
          checkUntrusted(state, state.openDecisions[0]?.id, { ...rest, kind });
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("legal choices with one field replaced by garbage never crash validate", () => {
    fc.assert(
      fc.property(
        stateArb,
        seedArb,
        fc.array(fc.nat(), { maxLength: 5 }),
        fc.oneof(
          fc.jsonValue(),
          fc.constantFrom(-1, 0.5, 1e9, Number.NaN, Infinity, "red", null, [], {}, true),
        ),
        (state, seed, path, replacement) => {
          const { decisionId, choice } = randomChoice(state, new Rng(seed));
          checkUntrusted(state, decisionId, mutate(choice, path, replacement));
        },
      ),
      { numRuns: 3000 },
    );
  });

  it("random JSON and seizure-shaped objects never crash validate on a seizure decision", () => {
    expect(SEIZURE_STATES.length).toBeGreaterThan(3);
    const item = fc.record(
      {
        color: fc.oneof(fc.constantFrom("red", "blue", "white"), fc.jsonValue()),
        lot: fc.jsonValue(),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(
        seizureStateArb,
        fc.oneof(
          fc.jsonValue(),
          fc.record({
            kind: fc.constantFrom("seizure", "repayLoan", "takeLoan", "endTurn"),
            containers: fc.oneof(fc.array(item, { maxLength: 4 }), fc.jsonValue()),
            paymentOrder: fc.oneof(
              fc.array(fc.constantFrom("red", "blue", "x"), { maxLength: 4 }),
              fc.jsonValue(),
            ),
          }),
        ),
        (state, choice) => {
          checkUntrusted(state, state.openDecisions[0]?.id, choice);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("legal seizure choices with one field replaced by garbage never crash validate", () => {
    fc.assert(
      fc.property(
        seizureStateArb,
        seedArb,
        fc.array(fc.nat(), { maxLength: 4 }),
        fc.oneof(fc.jsonValue(), fc.constantFrom(-1, 0.5, 1e9, 4, 5, "red", null, [], {}, true)),
        (state, seed, path, replacement) => {
          const { decisionId, choice } = randomChoice(state, new Rng(seed));
          checkUntrusted(state, decisionId, mutate(choice, path, replacement));
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("random JSON and Bank-shaped objects never crash validate on Bank decisions", () => {
    const open = BANK_STATES.map((st) => `${st.openDecisions[0]?.kind}:${st.phase}`);
    expect(open).toEqual(
      expect.arrayContaining([
        "returnPlacement:playing",
        "bankPlacement:playing",
        "bankPlacement:ending",
      ]),
    );
    const lots = (n: number) =>
      fc.oneof(
        fc.array(fc.dictionary(fc.constantFrom("red", "blue", "x"), fc.jsonValue()), {
          minLength: n,
          maxLength: n,
        }),
        fc.jsonValue(),
      );
    fc.assert(
      fc.property(
        fc.constantFrom(...BANK_STATES),
        fc.oneof(
          fc.jsonValue(),
          fc.record(
            {
              kind: fc.constantFrom("returnPlacement", "bankPlacement", "endTurn", "repayLoan"),
              placement: fc.oneof(
                fc.record({ factory: lots(4), harbor: lots(5) }, { requiredKeys: [] }),
                fc.jsonValue(),
              ),
              paymentOrder: fc.oneof(
                fc.array(fc.constantFrom("red", "yellow", "white", "x"), { maxLength: 15 }),
                fc.jsonValue(),
              ),
            },
            { requiredKeys: ["kind"] },
          ),
        ),
        (state, choice) => {
          checkUntrusted(state, state.openDecisions[0]?.id, choice);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("legal Bank decision choices with one field replaced by garbage never crash validate", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...BANK_STATES),
        seedArb,
        fc.array(fc.nat(), { maxLength: 5 }),
        fc.oneof(fc.jsonValue(), fc.constantFrom(-1, 0.5, 1e9, 4, 13, "red", null, [], {}, true)),
        (state, seed, path, replacement) => {
          const { decisionId, choice } = randomChoice(state, new Rng(seed));
          checkUntrusted(state, decisionId, mutate(choice, path, replacement));
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("Call Bank-shaped objects and mutated legal bids never crash validate", () => {
    expect(CALL_BANK_STATES.length).toBeGreaterThan(3);
    const tileLots = (n: number) =>
      fc.oneof(
        fc.array(fc.dictionary(fc.constantFrom("red", "green", "x"), fc.jsonValue()), {
          minLength: n,
          maxLength: n,
        }),
        fc.jsonValue(),
      );
    const shaped = fc.record(
      {
        kind: fc.constant("callBank"),
        lotKind: fc.oneof(fc.constantFrom("container", "cash"), fc.jsonValue()),
        lot: fc.oneof(fc.constantFrom(0, 1, 2, 3, -1), fc.jsonValue()),
        cash: fc.oneof(fc.integer({ min: -2, max: 60 }), fc.jsonValue()),
        loans: fc.oneof(fc.integer({ min: 0, max: 3 }), fc.jsonValue()),
        containers: fc.oneof(
          fc.record({ factory: tileLots(4), harbor: tileLots(5) }, { requiredKeys: [] }),
          fc.jsonValue(),
        ),
      },
      { requiredKeys: ["kind"] },
    );
    fc.assert(
      fc.property(fc.constantFrom(...CALL_BANK_STATES), shaped, (state, choice) => {
        checkUntrusted(state, state.openDecisions[0]?.id, choice);
      }),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...CALL_BANK_STATES),
        seedArb,
        fc.array(fc.nat(), { maxLength: 5 }),
        fc.oneof(fc.jsonValue(), fc.constantFrom(-1, 0.5, 1e9, 3, "cash", null, [], {}, true)),
        (state, seed, path, replacement) => {
          const [bid] = everyCandidateChoice(state, new Rng(seed)).filter(
            (c) => c.kind === "callBank",
          );
          expect(bid).toBeDefined();
          checkUntrusted(state, state.openDecisions[0]?.id, mutate(bid, path, replacement));
        },
      ),
      { numRuns: 2000 },
    );
  });
});
