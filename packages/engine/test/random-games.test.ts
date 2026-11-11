import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  checkInvariants,
  type GameState,
  openDecisions,
  resolve,
  totalCash,
  validate,
} from "../src/index.js";
import { configArb, seedArb } from "./arbitraries.js";
import { playRandomGame, type Step } from "./driver.js";
import { deepFreeze } from "./fixtures.js";

const MAX_STEPS = 600;

/**
 * Throws unless `value` is plain JSON data: so JSON.parse(JSON.stringify(value)) is deep-equal to
 * it. (Cheaper than a deep comparison on every step.)
 */
function assertPlainJson(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path} is ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      assertPlainJson(item, `${path}[${i}]`);
    });
    return;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, item] of Object.entries(value)) assertPlainJson(item, `${path}.${key}`);
    return;
  }
  throw new Error(`${path} is not plain JSON (${typeof value})`);
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/**
 * Resolves one step and checks everything the decision loop promises about it. Plain assertions,
 * not expect(), keep the per-step cost low.
 */
function checkedStep(step: Step, seenIds: Set<number>): GameState {
  const { before, decisionId, choice } = step;
  const where = `decision ${decisionId} ${JSON.stringify(choice)}`;
  const snapshot = JSON.stringify(before);
  const verdict = validate(before, decisionId, choice);
  assert(verdict.ok, `${where}: rejected: ${verdict.ok ? "" : verdict.reason}`);
  // Pure: resolving a deep-frozen copy works (any write would throw) and the input is unchanged.
  const result = resolve(deepFreeze(JSON.parse(snapshot) as GameState), decisionId, choice);
  assert(JSON.stringify(before) === snapshot, `${where}: input mutated`);
  // Deterministic: the same inputs give the same outputs.
  const serialized = JSON.stringify(result);
  const again = resolve(JSON.parse(snapshot) as GameState, decisionId, choice);
  assert(JSON.stringify(again) === serialized, `${where}: not deterministic`);
  // Plain JSON, so the state and events round-trip through JSON unchanged.
  assertPlainJson(result, "result");
  assert(JSON.stringify(JSON.parse(serialized)) === serialized, `${where}: JSON round trip`);
  const after = result.state;
  checkInvariants(after);
  assert(totalCash(after) === 0, `${where}: cash not conserved`);
  const open = openDecisions(after);
  if (after.phase === "playing") {
    // Exactly one open decision, with a fresh id larger than every earlier one (R-PROTO-1).
    assert(open.length === 1, `${where}: ${open.length} open decisions`);
    const next = open[0];
    assert(next !== undefined && next.id > decisionId, `${where}: id did not increase`);
    assert(!seenIds.has(next.id), `${where}: id ${next.id} reused`);
    seenIds.add(next.id);
    assert(!validate(after, decisionId, choice).ok, `${where}: resolved decision still open`);
  } else {
    assert(
      after.phase === "finished" && open.length === 0,
      `${where}: finished with open decisions`,
    );
  }
  for (const event of result.events) {
    assert(event.visibility.to === "all", `${where}: a non-public event`);
  }
  return after;
}

describe("random games", () => {
  it("keep every invariant, step by step, and some reach the game end", async ({ annotate }) => {
    let runs = 0;
    let finished = 0;
    fc.assert(
      fc.property(configArb, seedArb, (config, driverSeed) => {
        const seenIds = new Set<number>([0]);
        const { state } = playRandomGame(config, driverSeed, MAX_STEPS, (step) =>
          checkedStep(step, seenIds),
        );
        runs += 1;
        if (state.phase === "finished") finished += 1;
      }),
      { numRuns: 30 },
    );
    await annotate(`${finished}/${runs} random games finished within ${MAX_STEPS} steps`);
    // About a third finish (the rest fill every district and ship without delivery, which is a
    // later part of the engine); a tenth keeps this robust across fast-check seeds.
    expect(finished).toBeGreaterThanOrEqual(runs / 10);
  }, 60_000);

  it("finish in most short 3-player games, with the same step checks", async ({ annotate }) => {
    let finished = 0;
    for (let seed = 0; seed < 20; seed++) {
      const seenIds = new Set<number>([0]);
      const { state } = playRandomGame(
        { players: 3, length: "short", seed },
        seed + 100,
        1500,
        (step) => checkedStep(step, seenIds),
      );
      if (state.phase === "finished") finished += 1;
    }
    await annotate(`${finished}/20 short 3-player games finished`);
    expect(finished).toBeGreaterThanOrEqual(10);
  });
});
