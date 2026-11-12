import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type BankAuction,
  type Choice,
  checkInvariants,
  type GameEvent,
  type GameState,
  LOAN_AMOUNT,
  openDecisions,
  resolve,
  tileContainerCount,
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

/** How often the Bank auction rules fired, over a whole run, by lot kind where it matters. */
export interface AuctionCounts {
  started: { container: number; cash: number };
  outbid: { container: number; cash: number };
  wonAtTurnStart: { container: number; cash: number };
  wonAtGameEnd: number;
  returnPlacementDecisions: number;
  bankPlacementDecisions: number;
  /** bankPlacement decisions opened in the game-end sequence (phase "ending"). */
  endingDecisions: number;
  loadedFromHoldingArea: number;
  /** Steps after which 2 auctions were active (5 players only). */
  twoActive: number;
}

export function emptyAuctionCounts(): AuctionCounts {
  return {
    started: { container: 0, cash: 0 },
    outbid: { container: 0, cash: 0 },
    wonAtTurnStart: { container: 0, cash: 0 },
    wonAtGameEnd: 0,
    returnPlacementDecisions: 0,
    bankPlacementDecisions: 0,
    endingDecisions: 0,
    loadedFromHoldingArea: 0,
    twoActive: 0,
  };
}

function bidOf(a: BankAuction): number {
  return a.lotKind === "container" ? a.cash : tileContainerCount(a.containers);
}

/**
 * The step-level Bank auction properties of specs/BankAuction.tla:
 * - AuctionExits: an auction leaves the board (or changes holder) only by an outbid on the same
 *   lot, by its holder's win at its own turn start, or at game end;
 * - RaisesStrictly: a new holder bids at least 1 more; a holder's bid never changes;
 * - TokenLotFrozen: a lot holding a token before and after the step keeps its contents.
 */
function checkAuctionStep(
  before: GameState,
  after: GameState,
  choice: Choice,
  events: readonly GameEvent[],
  where: string,
  counts: AuctionCounts,
): void {
  const startedTurns = events.filter((e) => e.type === "turnStarted").map((e) => e.player);
  for (const a of before.bank.auctions) {
    const b = after.bank.auctions.find((x) => x.lotKind === a.lotKind && x.lot === a.lot);
    const lotOf = (s: GameState) =>
      JSON.stringify(
        a.lotKind === "container" ? s.bank.containerLots[a.lot] : s.bank.cashLots[a.lot],
      );
    if (b)
      assert(lotOf(before) === lotOf(after), `${where}: TokenLotFrozen on ${a.lotKind} ${a.lot}`);
    if (b && b.holder === a.holder) {
      assert(JSON.stringify(a) === JSON.stringify(b), `${where}: a holder's bid changed`);
      continue;
    }
    if (b) {
      assert(
        choice.kind === "callBank" &&
          choice.lotKind === a.lotKind &&
          choice.lot === a.lot &&
          b.holder === before.turn.activePlayer &&
          bidOf(b) >= bidOf(a) + 1,
        `${where}: AuctionExits/RaisesStrictly: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`,
      );
      continue;
    }
    const win = events.find(
      (e) =>
        e.type === "auctionWon" &&
        e.lotKind === a.lotKind &&
        e.lot === a.lot &&
        e.player === a.holder,
    );
    assert(win?.type === "auctionWon", `${where}: auction ${JSON.stringify(a)} vanished`);
    if (win.atGameEnd) {
      assert(after.phase !== "playing", `${where}: a game-end win while playing`);
    } else {
      // The holder's turn started in this step, or its turn start was waiting for a decision.
      const atTurnStart = startedTurns.includes(a.holder) || before.turn.step !== "actions";
      assert(
        atTurnStart && after.turn.activePlayer === a.holder,
        `${where}: AuctionExits: ${JSON.stringify(a)} won outside its holder's turn start`,
      );
    }
  }
  for (const e of events) {
    if (e.type === "auctionStarted") counts.started[e.auction.lotKind] += 1;
    if (e.type === "outbid") counts.outbid[e.auction.lotKind] += 1;
    if (e.type === "auctionWon") {
      if (e.atGameEnd) counts.wonAtGameEnd += 1;
      else counts.wonAtTurnStart[e.lotKind] += 1;
    }
    if (e.type === "decisionOpened" && e.decision.kind === "returnPlacement") {
      counts.returnPlacementDecisions += 1;
    }
    if (e.type === "decisionOpened" && e.decision.kind === "bankPlacement") {
      counts.bankPlacementDecisions += 1;
      if (after.phase === "ending" || after.phase === "finished") counts.endingDecisions += 1;
    }
    if (e.type === "loaded") counts.loadedFromHoldingArea += 1;
  }
  if (after.bank.auctions.length === 2) counts.twoActive += 1;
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
  before: GameState,
  after: GameState,
  events: readonly GameEvent[],
  where: string,
  counts: LoanCounts,
): void {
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
  // Bank auctions: a cash bid is paid into the cash lots, a won cash lot is emptied (pg. 14).
  const bidsPaid = sumOf(events, "auctionWon", (e) => (e.lotKind === "container" ? e.bid : 0));
  const lotsWon = sumOf(events, "auctionWon", (e) => (e.lotKind === "cash" ? e.won : 0));
  assert(
    bankDelta === interest + bidsPaid - lotsWon,
    `${where}: Bank cash lots moved by ${bankDelta}, interest ${interest}, bids ${bidsPaid}, won ${lotsWon}`,
  );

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
function checkedStep(
  step: Step,
  seenIds: Set<number>,
  counts = emptyLoanCounts(),
  auctions = emptyAuctionCounts(),
): GameState {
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
  if (after.phase === "finished") {
    assert(open.length === 0, `${where}: finished with open decisions`);
  } else {
    // Exactly one open decision, with a fresh id larger than every earlier one (R-PROTO-1): the
    // active player's turn move, or one out-of-turn decision while the turn waits (R-PROTO-7,
    // R-PROTO-8): a seizure for the player on the defaulter's right in the interest step, the
    // active player's Bank placement in the bankAuctions step, or the outbid player's
    // re-placement after the Call Bank. In the game-end sequence only Bank placements.
    assert(open.length === 1, `${where}: ${open.length} open decisions`);
    const next = open[0];
    assert(next !== undefined && next.id > decisionId, `${where}: id did not increase`);
    const active = after.turn.activePlayer;
    const n = after.players.length;
    const step = after.turn.step;
    const expected =
      after.phase === "ending"
        ? next.kind === "bankPlacement"
        : (next.kind === "turn" && next.player === active && step === "actions") ||
          (next.kind === "seizure" &&
            next.defaulter === active &&
            next.player === (active + n - 1) % n &&
            step === "interest") ||
          (next.kind === "bankPlacement" && next.player === active && step === "bankAuctions") ||
          (next.kind === "returnPlacement" &&
            next.player !== active &&
            step === "actions" &&
            choice.kind === "callBank");
    assert(expected, `${where}: unexpected open decision ${JSON.stringify(next)} (${after.phase})`);
    assert(!seenIds.has(next.id), `${where}: id ${next.id} reused`);
    seenIds.add(next.id);
    assert(!validate(after, decisionId, choice).ok, `${where}: resolved decision still open`);
  }
  checkAuctionStep(before, after, choice, result.events, where, auctions);
  for (const event of result.events) {
    assert(event.visibility.to === "all", `${where}: a non-public event`);
  }
  checkLoanBookkeeping(before, after, result.events, where, counts);
  return after;
}

describe("random games", () => {
  // Accumulated over the runs below and checked by the last test (they run in order).
  const auctions = emptyAuctionCounts();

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
          checkedStep(step, seenIds, counts, auctions),
        );
        runs += 1;
        if (state.phase === "finished") finished += 1;
      }),
      { numRuns: 30 },
    );
    await annotate(
      `${finished}/${runs} random games finished within ${MAX_STEPS} steps; loans: ${JSON.stringify(counts)}`,
    );
    // Some finish; without delivery income (a later part of the engine) loans drain the economy
    // and many games end up with every player at the loan limit and nothing left to produce.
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

  it("finish in most short games without loans, with the same step checks", async ({
    annotate,
  }) => {
    const finished = { 3: 0, 4: 0, 5: 0 };
    for (const players of [3, 4, 5] as const) {
      for (let seed = 0; seed < 10; seed++) {
        const seenIds = new Set<number>([0]);
        const { state } = playRandomGame(
          { players, length: "short", seed },
          seed + 100,
          1500,
          (step) => checkedStep(step, seenIds, emptyLoanCounts(), auctions),
          { loans: false },
        );
        if (state.phase === "finished") finished[players] += 1;
      }
    }
    await annotate(`short games finished out of 10, by player count: ${JSON.stringify(finished)}`);
    expect(finished[3]).toBeGreaterThanOrEqual(5);
  }, 60_000);

  it("exercise every Bank auction rule across the runs", async ({ annotate }) => {
    await annotate(`Bank auctions: ${JSON.stringify(auctions)}`);
    for (const kind of ["container", "cash"] as const) {
      expect(auctions.started[kind]).toBeGreaterThan(0);
      expect(auctions.outbid[kind]).toBeGreaterThan(0);
      expect(auctions.wonAtTurnStart[kind]).toBeGreaterThan(0);
    }
    expect(auctions.returnPlacementDecisions).toBeGreaterThan(0);
    expect(auctions.bankPlacementDecisions).toBeGreaterThan(0);
    expect(auctions.loadedFromHoldingArea).toBeGreaterThan(0);
    expect(auctions.wonAtGameEnd).toBeGreaterThan(0);
    expect(auctions.twoActive).toBeGreaterThan(0);
  });
});
