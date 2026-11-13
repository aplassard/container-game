import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  checkInvariants,
  type GameEvent,
  type GameState,
  LOAN_AMOUNT,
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

/** How often the loan rules fired, over a whole run. */
export interface LoanCounts {
  loansTaken: number;
  forcedLoans: number;
  repaid: number;
  interestPaid: number;
  defaults: number;
  /** Defaults whose seizure was applied at once: no real choice (R-PROTO-8). */
  autoSeizures: number;
  seizureDecisions: number;
  forgiven: number;
}

export function emptyLoanCounts(): LoanCounts {
  return {
    loansTaken: 0,
    forcedLoans: 0,
    repaid: 0,
    interestPaid: 0,
    defaults: 0,
    autoSeizures: 0,
    seizureDecisions: 0,
    forgiven: 0,
  };
}

function sumOf<T extends GameEvent["type"]>(
  events: readonly GameEvent[],
  type: T,
  value: (e: Extract<GameEvent, { type: T }>) => number,
): number {
  return events
    .filter((e): e is Extract<GameEvent, { type: T }> => e.type === type)
    .reduce((sum, e) => sum + value(e), 0);
}

/**
 * The loan bookkeeping of one step: the supply ledger moves by exactly -$10 per loan taken and
 * +$10 per loan repaid (besides build costs, the only other supply payment), and each interest
 * step settles exactly the loans held when it began: dollars paid + dollars defaulted = loans, and
 * each defaulted dollar is a seized container (now, or by the seizure decision it opens) or
 * forgiven (pg. 17, R-RULE-12a/12b, InterestCorrect).
 */
function checkLoanBookkeeping(
  step: Step,
  after: GameState,
  events: readonly GameEvent[],
  where: string,
  counts: LoanCounts,
): void {
  const { before } = step;
  const taken = sumOf(events, "loanTaken", (e) => e.count);
  const repaid = sumOf(events, "loanRepaid", (e) => e.count);
  const builds = sumOf(events, "built", (e) => e.cost);
  const supplyDelta = after.supply.cash - before.supply.cash;
  assert(
    supplyDelta === builds + LOAN_AMOUNT * (repaid - taken),
    `${where}: supply cash moved by ${supplyDelta}, loans ${taken} taken / ${repaid} repaid, builds ${builds}`,
  );
  const bankDelta =
    after.bank.cashLots.reduce((a, b) => a + b, 0) -
    before.bank.cashLots.reduce((a, b) => a + b, 0);
  const interest = sumOf(events, "interestPaid", (e) => e.amount);
  assert(
    bankDelta === interest,
    `${where}: Bank cash lots moved by ${bankDelta}, interest ${interest}`,
  );

  // Interest is charged only by a turn's start, once per turn (pg. 6 step 1): a step charges at
  // most one interest payment and one default per turn it starts. In particular, resolving a
  // seizure resumes the paused turn start without charging again.
  const starts = events.filter((e) => e.type === "turnStarted").length;
  const forced = sumOf(events, "loanTaken", (e) => (e.forced ? 1 : 0));
  const charges = events.filter((e) => e.type === "interestPaid").length;
  const defaults = events.filter((e) => e.type === "defaulted").length;
  assert(
    forced <= starts && charges <= starts && defaults <= starts,
    `${where}: ${forced} forced loans, ${charges} interest payments, ${defaults} defaults in a step starting ${starts} turn(s)`,
  );
  if (before.openDecisions.find((d) => d.id === step.decisionId)?.kind === "seizure") {
    assert(
      starts === 0 && forced === 0 && charges === 0 && defaults === 0 && bankDelta === 0,
      `${where}: resolving a seizure charged interest again or moved the Bank cash lots`,
    );
  }

  for (const started of events.filter((e) => e.type === "turnStarted")) {
    const id = started.player;
    const mine = events.filter((e) => "player" in e && e.player === id);
    const loans = before.players[id]?.loans ?? -1;
    const paid = sumOf(mine, "interestPaid", (e) => e.amount);
    const unpaid = sumOf(mine, "defaulted", (e) => e.unpaid);
    assert(
      paid + unpaid === loans,
      `${where}: player ${id} had ${loans} loans, paid ${paid} + defaulted ${unpaid}`,
    );
    const forgiven = sumOf(mine, "interestForgiven", (e) => e.amount);
    const seized = sumOf(mine, "containersSeized", (e) => e.containers.length);
    const pending = sumOf(events, "decisionOpened", (e) =>
      e.decision.kind === "seizure" ? e.decision.locations.length : 0,
    );
    assert(
      unpaid === seized + pending + forgiven,
      `${where}: ${unpaid} defaulted = ${seized} seized + ${pending} pending + ${forgiven} forgiven`,
    );
    if (unpaid > 0) counts.defaults += 1;
    if (seized > 0) counts.autoSeizures += 1;
    if (pending > 0) counts.seizureDecisions += 1;
    if (forgiven > 0) counts.forgiven += 1;
  }
  counts.loansTaken += taken;
  counts.forcedLoans += sumOf(events, "loanTaken", (e) => (e.forced ? e.count : 0));
  counts.repaid += repaid;
  counts.interestPaid += interest;
}

/**
 * Resolves one step and checks everything the decision loop promises about it. Plain assertions,
 * not expect(), keep the per-step cost low.
 */
function checkedStep(step: Step, seenIds: Set<number>, counts = emptyLoanCounts()): GameState {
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
    // Exactly one open decision, with a fresh id larger than every earlier one (R-PROTO-1): the
    // active player's turn move, or a seizure for the player on the defaulter's right while the
    // turn waits in the interest step (R-PROTO-7, R-PROTO-8).
    assert(open.length === 1, `${where}: ${open.length} open decisions`);
    const next = open[0];
    assert(next !== undefined && next.id > decisionId, `${where}: id did not increase`);
    const active = after.turn.activePlayer;
    const n = after.players.length;
    assert(
      (next.kind === "turn" && next.player === active && after.turn.step === "actions") ||
        (next.kind === "seizure" &&
          next.defaulter === active &&
          next.player === (active + n - 1) % n &&
          after.turn.step === "interest"),
      `${where}: unexpected open decision ${JSON.stringify(next)}`,
    );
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
  checkLoanBookkeeping(step, after, result.events, where, counts);
  return after;
}

describe("random games", () => {
  it("keep every invariant and the loan bookkeeping, step by step, and reach defaults", async ({
    annotate,
  }) => {
    let runs = 0;
    let finished = 0;
    const counts = emptyLoanCounts();
    fc.assert(
      fc.property(configArb, seedArb, (config, driverSeed) => {
        const seenIds = new Set<number>([0]);
        const { state } = playRandomGame(config, driverSeed, MAX_STEPS, (step) =>
          checkedStep(step, seenIds, counts),
        );
        runs += 1;
        if (state.phase === "finished") finished += 1;
      }),
      { numRuns: 30 },
    );
    await annotate(
      `${finished}/${runs} random games finished within ${MAX_STEPS} steps; loans: ${JSON.stringify(counts)}`,
    );
    // Why so low: in this engine version the Off-Shore Bank only takes. Interest and seizures flow
    // into its lots and nothing flows back out until Bank auctions and delivery auctions land, so
    // loan games end in a dead economy: every player at 2 loans, $0 and no containers. Not stuck
    // (End Turn is always open), but no Produce, so no game end. Later parts raise this threshold.
    expect(finished).toBeGreaterThanOrEqual(1);
    // The random players exercise every loan rule.
    expect(counts.loansTaken).toBeGreaterThan(0);
    expect(counts.repaid).toBeGreaterThan(0);
    expect(counts.forcedLoans).toBeGreaterThan(0);
    expect(counts.defaults).toBeGreaterThan(0);
    expect(counts.autoSeizures).toBeGreaterThan(0);
    expect(counts.seizureDecisions).toBeGreaterThan(0);
    expect(counts.forgiven).toBeGreaterThan(0);
  }, 60_000);

  it("finish in most short 3-player games without loans, with the same step checks", async ({
    annotate,
  }) => {
    let finished = 0;
    const counts = emptyLoanCounts();
    for (let seed = 0; seed < 20; seed++) {
      const seenIds = new Set<number>([0]);
      const { state } = playRandomGame(
        { players: 3, length: "short", seed },
        seed + 100,
        1500,
        (step) => checkedStep(step, seenIds, counts),
        { loans: false },
      );
      if (state.phase === "finished") finished += 1;
    }
    await annotate(`${finished}/20 short 3-player games finished`);
    expect(finished).toBeGreaterThanOrEqual(10);
    // No loan at all: so no interest, default or seizure either.
    expect(counts).toEqual(emptyLoanCounts());
  });
});
