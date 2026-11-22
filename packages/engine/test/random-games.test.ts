import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type BankAuction,
  type Choice,
  checkInvariants,
  type GameEvent,
  type GameState,
  gameEndReason,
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
import { privateEventProblems, sealedRoundLeaks } from "./sealed.js";

/** Several times the longest random game seen (about 500 steps, see full-games.test.ts). */
const MAX_STEPS = 2500;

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
  /** Turn starts (or game-end sequences) resumed after a bankPlacement, with no second interest. */
  bankPlacementResumes: number;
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
    bankPlacementResumes: 0,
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

/** How often the delivery auction rules fired, over a whole run. */
export interface DeliveryCounts {
  deliveries: number;
  /** Settled with a single highest bid and no runoff. */
  singleWinner: number;
  runoffs: number;
  /** Finalists still tied after the runoff. */
  tieSurvived: number;
  /** The seller named the winner among tied finalists. */
  sellerPick: number;
  accepted: number;
  buyouts: number;
  buyoutWithLoan: number;
  /** An accept that carried a loan (R-AUC-6). */
  acceptWithLoan: number;
  /** Delivery or runoff bids that carried loans. */
  bidWithLoan: number;
  /** Every initial bid was $0. */
  allZero: number;
  /** A delivery settled in the turn that triggered the game end. */
  inGameEndTurn: number;
  /** A delivery settled after the seller's first action of the turn (no other action taken). */
  onFirstAction: number;
  onSecondAction: number;
}

export function emptyDeliveryCounts(): DeliveryCounts {
  return {
    deliveries: 0,
    singleWinner: 0,
    runoffs: 0,
    tieSurvived: 0,
    sellerPick: 0,
    accepted: 0,
    buyouts: 0,
    buyoutWithLoan: 0,
    acceptWithLoan: 0,
    bidWithLoan: 0,
    allZero: 0,
    inGameEndTurn: 0,
    onFirstAction: 0,
    onSecondAction: 0,
  };
}

/**
 * The step-level delivery auction checks: no sealed amount leaks before its round closes, and the
 * open decisions are exactly the phase's (also an invariant; checked here from the events).
 */
function checkDeliveryStep(
  before: GameState,
  after: GameState,
  decisionId: number,
  choice: Choice,
  events: readonly GameEvent[],
  where: string,
  counts: DeliveryCounts,
): void {
  const decision = before.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind === "deliveryBid" || decision?.kind === "runoffBid") {
    const leaks = sealedRoundLeaks(events, decision.player);
    assert(leaks.length === 0, `${where}: sealed bid leaked: ${leaks.join("; ")}`);
    if ("loans" in choice && (choice.loans ?? 0) > 0) counts.bidWithLoan += 1;
  }
  const problems = privateEventProblems(events);
  assert(problems.length === 0, `${where}: ${problems.join("; ")}`);
  for (const e of events) {
    if (e.type === "runoffStarted") counts.runoffs += 1;
    if (e.type === "bidsRevealed" && e.bids.every((b) => b.amount === 0)) counts.allZero += 1;
    if (e.type === "deliverySettled") {
      counts.deliveries += 1;
      if (e.action === "buyout") counts.buyouts += 1;
      else counts.accepted += 1;
      const delivery = before.delivery;
      assert(delivery !== null, `${where}: settled without an auction`);
      if (delivery.runoffBidders.length === 0) counts.singleWinner += 1;
      if (delivery.finalists.length > 1) {
        counts.tieSurvived += 1;
        if (choice.kind === "seller" && choice.action === "accept" && choice.winner !== undefined)
          counts.sellerPick += 1;
      }
      if (choice.kind === "seller" && (choice.loans ?? 0) > 0) {
        if (choice.action === "buyout") counts.buyoutWithLoan += 1;
        else counts.acceptWithLoan += 1;
      }
      if (before.turn.gameEndTriggered) counts.inGameEndTurn += 1;
      if (before.turn.actionsUsed === 1) counts.onFirstAction += 1;
      else counts.onSecondAction += 1;
      // The seller's turn ended in the same step (R-RULE-6).
      assert(
        events.some((x) => x.type === "turnEnded" && x.player === delivery.seller),
        `${where}: the seller's turn did not end after the auction`,
      );
    }
  }
  if (after.delivery) {
    const { phase, bidders, runoffBidders } = after.delivery;
    const open = after.openDecisions.map((d) => `${d.kind}:${d.player}`).sort();
    const expected =
      phase === "bidding"
        ? bidders.filter((b) => b.bid === null).map((b) => `deliveryBid:${b.player}`)
        : phase === "runoff"
          ? bidders
              .filter((b) => runoffBidders.includes(b.player) && b.runoffBid === null)
              .map((b) => `runoffBid:${b.player}`)
          : [`sellerDecision:${after.delivery.seller}`];
    // A sealed round closes at its fixed time, with its roundClose (R-AUC-7).
    if (phase !== "sellerDecision") expected.push(`roundClose:${after.delivery.seller}`);
    assert(
      open.join() === expected.sort().join(),
      `${where}: open decisions [${open}] in the ${phase} phase, expected [${expected}]`,
    );
  }
}

/** The active auction whose holder comes first in turn order from the active player. */
function firstInTurnOrder(state: GameState): BankAuction | undefined {
  const n = state.players.length;
  const seat = (a: BankAuction): number => (a.holder - state.turn.activePlayer + n) % n;
  return [...state.bank.auctions].sort((a, b) => seat(a) - seat(b))[0];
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
  // The government subsidy of an accepted delivery comes from the supply (pg. 16).
  const subsidies = sumOf(events, "deliverySettled", (e) =>
    e.action === "accept" ? e.subsidy : 0,
  );
  const supplyDelta = after.supply.cash - before.supply.cash;
  assert(
    supplyDelta === builds + LOAN_AMOUNT * (repaid - taken) - subsidies,
    `${where}: supply cash moved by ${supplyDelta}, loans ${taken} taken / ${repaid} repaid, builds ${builds}, subsidies ${subsidies}`,
  );
  const bankDelta =
    after.bank.cashLots.reduce((a, b) => a + b, 0) -
    before.bank.cashLots.reduce((a, b) => a + b, 0);
  const interest = sumOf(events, "interestPaid", (e) => e.amount);
  // Bank auctions: a cash bid is paid into the cash lots, a won cash lot is emptied (pg. 14).
  const bidsPaid = sumOf(events, "auctionWon", (e) => (e.lotKind === "container" ? e.bid : 0));
  const lotsWon = sumOf(events, "auctionWon", (e) => (e.lotKind === "cash" ? e.won : 0));
  // A delivery buyout pays the winning total into the Bank cash lots (pg. 16).
  const buyouts = sumOf(events, "deliverySettled", (e) => (e.action === "buyout" ? e.price : 0));
  assert(
    bankDelta === interest + bidsPaid - lotsWon + buyouts,
    `${where}: Bank cash lots moved by ${bankDelta}, interest ${interest}, bids ${bidsPaid}, won ${lotsWon}, buyouts ${buyouts}`,
  );

  // Interest is charged only by a turn's start, once per turn (pg. 6 step 1): a step charges at
  // most one interest payment and one default per turn it starts. In particular, resolving a
  // seizure or a Bank placement resumes the paused turn start (or the game-end sequence) without
  // charging again; the Bank cash lots then move only by Bank auction wins.
  const starts = events.filter((e) => e.type === "turnStarted").length;
  const forced = sumOf(events, "loanTaken", (e) => (e.forced ? 1 : 0));
  const charges = events.filter((e) => e.type === "interestPaid").length;
  const defaults = events.filter((e) => e.type === "defaulted").length;
  assert(
    forced <= starts && charges <= starts && defaults <= starts,
    `${where}: ${forced} forced loans, ${charges} interest payments, ${defaults} defaults in a step starting ${starts} turn(s)`,
  );
  const resumed = before.openDecisions.find((d) => d.id === step.decisionId)?.kind;
  if (resumed === "seizure" || resumed === "bankPlacement") {
    assert(
      starts === 0 &&
        forced === 0 &&
        charges === 0 &&
        defaults === 0 &&
        bankDelta === bidsPaid - lotsWon,
      `${where}: resolving a ${resumed} charged interest again or moved the Bank cash lots`,
    );
    if (resumed === "bankPlacement") counts.bankPlacementResumes += 1;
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
function checkedStep(
  step: Step,
  seenIds: Set<number>,
  counts = emptyLoanCounts(),
  auctions = emptyAuctionCounts(),
  deliveries = emptyDeliveryCounts(),
): GameState {
  const { before, decisionId, choice } = step;
  const where = `decision ${decisionId} ${JSON.stringify(choice)}`;
  const snapshot = JSON.stringify(before);
  const verdict = validate(before, decisionId, choice);
  assert(verdict.ok, `${where}: rejected: ${verdict.ok ? "" : verdict.reason}`);
  // Pure: resolving a deep-frozen copy works (any write would throw) and the input is unchanged.
  const result = resolve(
    deepFreeze(JSON.parse(snapshot) as GameState),
    decisionId,
    choice,
    "player",
  );
  assert(JSON.stringify(before) === snapshot, `${where}: input mutated`);
  // Deterministic: the same inputs give the same outputs.
  const serialized = JSON.stringify(result);
  const again = resolve(JSON.parse(snapshot) as GameState, decisionId, choice, "player");
  assert(JSON.stringify(again) === serialized, `${where}: not deterministic`);
  // Plain JSON, so the state and events round-trip through JSON unchanged.
  assertPlainJson(result, "result");
  assert(JSON.stringify(JSON.parse(serialized)) === serialized, `${where}: JSON round trip`);
  const after = result.state;
  checkInvariants(after);
  assert(totalCash(after) === 0, `${where}: cash not conserved`);
  const open = openDecisions(after);
  // Every decision opened by this step has a fresh id, larger than every earlier one (R-PROTO-1).
  for (const e of result.events) {
    if (e.type !== "decisionOpened") continue;
    assert(e.decision.id > decisionId, `${where}: id did not increase`);
    assert(!seenIds.has(e.decision.id), `${where}: id ${e.decision.id} reused`);
    seenIds.add(e.decision.id);
  }
  if (after.phase === "finished") {
    assert(open.length === 0, `${where}: finished with open decisions`);
  } else if (after.delivery) {
    // A delivery auction: exactly the decisions of its phase are open (checkDeliveryStep): every
    // missing bid at once while bidding (R-PROTO-7), else one per runoff bidder, else the
    // seller's. Never a turn move, seizure or re-placement alongside (checkInvariants).
    assert(open.length >= 1, `${where}: a delivery auction with no open decision`);
    assert(!validate(after, decisionId, choice).ok, `${where}: resolved decision still open`);
  } else {
    // Otherwise exactly one open decision (R-PROTO-1): the active player's turn move, or one
    // out-of-turn decision while the turn waits (R-PROTO-7, R-PROTO-8): a seizure for the player
    // on the defaulter's right in the interest step, the active player's Bank placement in the
    // bankAuctions step, or the outbid player's re-placement after the Call Bank. In the
    // game-end sequence only Bank placements.
    assert(open.length === 1, `${where}: ${open.length} open decisions`);
    const next = open[0];
    assert(next !== undefined, `${where}: no open decision`);
    const active = after.turn.activePlayer;
    const n = after.players.length;
    const step = after.turn.step;
    const expected =
      after.phase === "ending"
        ? // The holder of the container bid tile, first of the remaining auctions in turn order
          // from the active player (R-BANK-4).
          next.kind === "bankPlacement" &&
          firstInTurnOrder(after)?.lotKind === "cash" &&
          firstInTurnOrder(after)?.holder === next.player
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
    assert(!validate(after, decisionId, choice).ok, `${where}: resolved decision still open`);
  }
  checkAuctionStep(before, after, choice, result.events, where, auctions);
  // Every event is public except a bidder's own bidEscrowed (checkDeliveryStep).
  checkDeliveryStep(before, after, decisionId, choice, result.events, where, deliveries);
  checkLoanBookkeeping(step, after, result.events, where, counts);
  return after;
}

describe("random games", () => {
  it("keep every invariant and the loan bookkeeping, step by step, and reach defaults", async ({
    annotate,
  }) => {
    let runs = 0;
    let finished = 0;
    let dead = 0;
    const counts = emptyLoanCounts();
    fc.assert(
      fc.property(configArb, seedArb, (config, driverSeed) => {
        const seenIds = new Set<number>([0]);
        const { state } = playRandomGame(config, driverSeed, MAX_STEPS, (step) =>
          checkedStep(step, seenIds, counts),
        );
        runs += 1;
        if (state.phase === "finished") finished += 1;
        if (state.phase === "finished" && gameEndReason(state) === "deadEconomy") dead += 1;
      }),
      { numRuns: 30 },
    );
    await annotate(
      `${finished}/${runs} random games finished within ${MAX_STEPS} steps (${dead} by a dead economy); loans: ${JSON.stringify(counts)}`,
    );
    // Every game finishes: when Produce empties a second colour of the supply (pg. 18), or in the
    // rare dead economy where no one can act any more (R-RULE-36).
    expect(finished).toBe(runs);
    // The random players exercise every loan rule.
    expect(counts.loansTaken).toBeGreaterThan(0);
    expect(counts.repaid).toBeGreaterThan(0);
    expect(counts.forcedLoans).toBeGreaterThan(0);
    expect(counts.defaults).toBeGreaterThan(0);
    expect(counts.autoSeizures).toBeGreaterThan(0);
    expect(counts.seizureDecisions).toBeGreaterThan(0);
    expect(counts.forgiven).toBeGreaterThan(0);
  }, 60_000);

  it("finish in short games with and without loans, with the same step checks", async ({
    annotate,
  }) => {
    const finished = { 3: 0, 4: 0, 5: 0 };
    const counts = emptyLoanCounts();
    for (const players of [3, 4, 5] as const) {
      for (let seed = 0; seed < 10; seed++) {
        const seenIds = new Set<number>([0]);
        const { state } = playRandomGame(
          { players, length: "short", seed },
          seed + 100,
          1500,
          (step) => checkedStep(step, seenIds, counts),
          { loans: false },
        );
        if (state.phase === "finished") finished[players] += 1;
      }
    }
    await annotate(`short games finished out of 10, by player count: ${JSON.stringify(finished)}`);
    for (const players of [3, 4, 5] as const) expect(finished[players]).toBe(10);
    // No loan at all (none of these games stalls, see `stalled` in driver.ts): so no interest,
    // default or seizure either.
    expect({ ...counts, bankPlacementResumes: 0 }).toEqual(emptyLoanCounts());
  }, 60_000);

  it("exercise every Bank auction rule", async ({ annotate }) => {
    // Self-contained: fixed games (3-5 players, with and without loans) until every rule fired.
    const auctions = emptyAuctionCounts();
    const loans = emptyLoanCounts();
    const done = (): boolean =>
      (["container", "cash"] as const).every(
        (k) => auctions.started[k] > 0 && auctions.outbid[k] > 0 && auctions.wonAtTurnStart[k] > 0,
      ) &&
      auctions.returnPlacementDecisions > 0 &&
      auctions.bankPlacementDecisions > 0 &&
      auctions.endingDecisions > 0 &&
      auctions.loadedFromHoldingArea > 0 &&
      auctions.wonAtGameEnd > 0 &&
      auctions.twoActive > 0 &&
      loans.bankPlacementResumes > 0;
    let games = 0;
    for (let seed = 0; seed < 60 && !done(); seed++, games++) {
      const seenIds = new Set<number>([0]);
      playRandomGame(
        { players: (3 + (seed % 3)) as 3 | 4 | 5, length: "short", seed },
        seed + 1000,
        1500,
        (step) => checkedStep(step, seenIds, loans, auctions),
        { loans: seed % 2 === 0 },
      );
    }
    await annotate(`Bank auctions over ${games} games: ${JSON.stringify(auctions)}`);
    for (const kind of ["container", "cash"] as const) {
      expect(auctions.started[kind]).toBeGreaterThan(0);
      expect(auctions.outbid[kind]).toBeGreaterThan(0);
      expect(auctions.wonAtTurnStart[kind]).toBeGreaterThan(0);
    }
    expect(auctions.returnPlacementDecisions).toBeGreaterThan(0);
    expect(auctions.bankPlacementDecisions).toBeGreaterThan(0);
    expect(auctions.endingDecisions).toBeGreaterThan(0);
    expect(auctions.loadedFromHoldingArea).toBeGreaterThan(0);
    expect(auctions.wonAtGameEnd).toBeGreaterThan(0);
    expect(auctions.twoActive).toBeGreaterThan(0);
    // The bankPlacement resume path was checked for a second interest charge.
    expect(loans.bankPlacementResumes).toBeGreaterThan(0);
  }, 60_000);

  it("exercise every delivery auction rule", async ({ annotate }) => {
    // Self-contained: fixed games (3-5 players, with and without loans) until every rule fired.
    const deliveries = emptyDeliveryCounts();
    const done = (): boolean => Object.values(deliveries).every((n) => n > 0);
    let games = 0;
    for (let seed = 0; seed < 80 && !done(); seed++, games++) {
      const seenIds = new Set<number>([0]);
      playRandomGame(
        { players: (3 + (seed % 3)) as 3 | 4 | 5, length: "short", seed },
        seed + 2000,
        1500,
        (step) => checkedStep(step, seenIds, emptyLoanCounts(), emptyAuctionCounts(), deliveries),
        { loans: seed % 2 === 0 },
      );
    }
    await annotate(`delivery auctions over ${games} games: ${JSON.stringify(deliveries)}`);
    for (const [name, n] of Object.entries(deliveries)) {
      expect(n, name).toBeGreaterThan(0);
    }
  }, 60_000);
});
