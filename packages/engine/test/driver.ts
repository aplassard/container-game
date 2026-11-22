// A random player for property tests: from any state with an open decision it picks a random
// legal choice, using legalMoves / seizureMoves plus random lot arrangements. It is biased toward
// producing and buying so that random games reach the game end. Later parts of the engine extend
// `candidates` with their moves and decision kinds.
//
// Bank: every player sometimes calls the Bank (starting or outbidding, with cash or containers,
// cash bids sometimes with loans) and resolves returnPlacement / bankPlacement decisions at
// random (the timeout default a fifth of the time).
//
// Delivery: a ship in the ocean with cargo often sails to Container Island, and a ship with
// cargo elsewhere often heads for the ocean. Bids and runoff bids are random ($0, the maximum,
// anything in between, sometimes with loans; the timeout default a sixth of the time); the
// seller accepts (naming a random finalist when tied, sometimes also when not, sometimes with a
// loan) or buys out (with the loans it needs, sometimes one more). While several bid decisions
// are open, a random one is resolved next, so the order of sealed bids varies.
//
// Loans: every player sometimes borrows (as a free action or attached to a payment) and repays.
// Some players are "borrowers" (see `isBorrower`): they borrow to the limit, spend everything and
// never repay, so random games reach forced loans, defaults, seizures and forgiven interest.
// In the `loans: false` mode nobody borrows, except to break a stall (see `stalled`).

import {
  type BankPlacementChoice,
  type BankPlacementMoves,
  bankPlacementMoves,
  type CallBankMoves,
  type Choice,
  type Color,
  type ColorCounts,
  createGame,
  type Decision,
  type DeliveryBidChoice,
  type DeliveryBidMoves,
  deliveryBidMoves,
  emptyCounts,
  type GameConfig,
  type GameState,
  idleSeats,
  type LotOffer,
  legalMoves,
  loansNeededFor,
  type OwnDecision,
  type PlayerState,
  type PrngState,
  type ReturnPlacementChoice,
  type ReturnPlacementMoves,
  type RunoffBidChoice,
  type RunoffBidMoves,
  randomInt,
  resolve,
  returnPlacementMoves,
  runoffBidMoves,
  type SealedBidMoves,
  type SeizureChoice,
  type SeizureMoves,
  type SellerChoice,
  type SellerMoves,
  type SellerOffer,
  seedPrng,
  seizureMoves,
  sellerMoves,
  sumCounts,
  sumLots,
  type TileContainers,
  type TurnChoice,
  type TurnMoves,
} from "../src/index.js";

const COLOR_ORDER: readonly Color[] = ["red", "yellow", "green", "blue", "white"];

/**
 * A mutable PRNG cursor over the engine's pure mulberry32. `loans: false` makes the random player
 * never borrow (for tests about the game end, which without delivery income a loan economy
 * rarely reaches), except in a stall (see `stalled`).
 */
export class Rng {
  private state: PrngState;
  readonly loans: boolean;

  constructor(seed: number, options: { loans?: boolean } = {}) {
    this.state = seedPrng(seed);
    this.loans = options.loans ?? true;
  }

  int(bound: number): number {
    const drawn = randomInt(this.state, bound);
    this.state = drawn.state;
    return drawn.value;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }

  chance(percent: number): boolean {
    return this.int(100) < percent;
  }
}

function totals(lots: readonly ColorCounts[]): ColorCounts {
  const t = emptyCounts();
  for (const lot of lots) for (const c of COLOR_ORDER) t[c] += lot[c];
  return t;
}

/** Each container of `contents` goes to a uniformly random lot. */
export function randomArrangement<T extends ColorCounts[]>(
  rng: Rng,
  contents: ColorCounts,
  lotCount: number,
): T {
  const lots = Array.from({ length: lotCount }, emptyCounts);
  for (const c of COLOR_ORDER) {
    for (let i = 0; i < contents[c]; i++) {
      const lot = lots[rng.int(lotCount)];
      if (lot) lot[c] += 1;
    }
  }
  return lots as T;
}

function add(a: ColorCounts, b: ColorCounts): ColorCounts {
  const sum = emptyCounts();
  for (const c of COLOR_ORDER) sum[c] = a[c] + b[c];
  return sum;
}

/**
 * A borrower borrows to the limit, spends everything and never repays. Fixed per game and seat:
 * about a third of the seats.
 */
export function isBorrower(state: GameState, player: number): boolean {
  return (Math.abs(state.config.seed % 3) + player) % 3 === 0;
}

/**
 * Buys a random affordable selection of at least 1 container from `seller`: containers in random
 * order, each taken while `cash` and space last. The cheapest affordable one is always reachable.
 * Returns the containers and their price.
 */
function randomPurchase(
  rng: Rng,
  seller: SellerOffer,
  lotCount: number,
  cash: number,
  space: number,
) {
  const units: { lot: LotOffer; color: Color }[] = [];
  for (const lot of seller.lots) {
    for (const color of COLOR_ORDER)
      for (let i = 0; i < lot.containers[color]; i++) units.push({ lot, color });
  }
  const bought = Array.from({ length: lotCount }, emptyCounts);
  let left = cash;
  let room = rng.int(space) + 1;
  for (let i = units.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [units[i], units[j]] = [units[j] as (typeof units)[number], units[i] as (typeof units)[number]];
  }
  for (const { lot, color } of units) {
    if (room === 0) break;
    if (lot.price > left) continue;
    const target = bought[lot.lot];
    if (!target) continue;
    target[color] += 1;
    left -= lot.price;
    room -= 1;
  }
  return { bought, price: cash - left };
}

/** The loans to attach to a payment of `cost`: what it needs, sometimes one more if available. */
function loansFor(rng: Rng, moves: TurnMoves, cost: number, borrower: boolean): number {
  const needed = loansNeededFor(moves.cash, cost);
  const extra =
    rng.loans && needed < moves.loans.available && rng.chance(borrower ? 50 : 5) ? 1 : 0;
  return needed + extra;
}

/** `{ loans }` when above 0, else nothing (the field is optional). */
function withLoans(loans: number): { loans?: number } {
  return loans > 0 ? { loans } : {};
}

type Candidate = [weight: number, make: () => TurnChoice];

/**
 * What the random player knows about its own seat besides the moves: its board (from the state, or
 * from its view), whether it plays as a borrower, and whether this is the game-end turn.
 */
export interface Seat {
  me: Pick<PlayerState, "factoryLots" | "harborLots" | "ship">;
  borrower: boolean;
  gameEndTriggered: boolean;
  /** See `stalled`; a view-driven player cannot tell (other hands are hidden), so leaves it out. */
  stalled?: boolean;
}

/**
 * Every hand is empty and no container is on any board outside the scoring areas, with no auction
 * active; idle seats (R-RULE-37) aside, unless every seat is idle. If every player were at the
 * loan limit that would be the engine's dead economy, which ends the game (R-RULE-36, R-RULE-37);
 * below the limit a player can still borrow, produce and restart the economy. The `loans: false`
 * mode borrows only here, so its games cannot stall forever.
 */
export function stalled(state: GameState): boolean {
  const idle = idleSeats(state);
  const ignored = idle.length < state.players.length ? idle : [];
  return (
    state.phase === "playing" &&
    state.delivery === null &&
    state.bank.auctions.length === 0 &&
    state.players.every(
      (p) =>
        ignored.includes(p.id) ||
        (p.cash === 0 &&
          sumLots(p.factoryLots) + sumLots(p.harborLots) === 0 &&
          sumCounts(p.ship.cargo) + sumCounts(p.holdingArea) === 0),
    )
  );
}

function seatOf(state: GameState, player: number): Seat {
  const me = state.players[player];
  if (!me) throw new Error(`no player ${player}`);
  return {
    me,
    borrower: isBorrower(state, player),
    gameEndTriggered: state.turn.gameEndTriggered,
    stalled: stalled(state),
  };
}

function candidates(seat: Seat, moves: TurnMoves, rng: Rng): Candidate[] {
  const { me } = seat;
  const borrower = rng.loans && seat.borrower;
  // Weight 0 drops a candidate.
  const lend = (weight: number): number => (rng.loans ? weight : 0);
  const list: Candidate[] = [[moves.actionsLeft === 0 ? 100 : 3, () => ({ kind: "endTurn" })]];
  const { build, produce, factoryPurchase, harborPurchase, sail } = moves;
  // Spending limit for a purchase from `seller`: a borrower spends its whole budget; others stay
  // within cash unless only a loan makes the seller affordable.
  const withinCash = (seller: SellerOffer): boolean =>
    seller.lots.some((lot) => lot.price <= moves.cash);
  const spendable = (seller: SellerOffer): number =>
    borrower || (rng.loans && (!withinCash(seller) || rng.chance(10))) ? moves.budget : moves.cash;
  // Others rarely pay for anything with a loan.
  const payWeight = (weight: number, loansNeeded: number): number =>
    borrower || loansNeeded === 0 ? weight : lend(1);
  const purchaseWeight = (sellers: readonly SellerOffer[], weight: number): number =>
    borrower ? 40 : sellers.some(withinCash) ? weight : lend(2);
  if (moves.takeLoan) {
    const { max } = moves.takeLoan;
    // In a stall even the `loans: false` mode borrows: nothing else can restart the economy.
    const weight = seat.stalled && !rng.loans ? 100 : borrower ? 30 : lend(1);
    list.push([weight, () => ({ kind: "takeLoan", count: rng.int(max) + 1 })]);
  }
  if (moves.repayLoan && !borrower) {
    const { max } = moves.repayLoan;
    // Others repay as soon as they can: without delivery income (a later part of the engine)
    // interest would otherwise drag every borrower to the limit.
    list.push([60, () => ({ kind: "repayLoan", count: rng.int(max) + 1 })]);
  }
  if (build.factory) {
    const { colors, cost, loansNeeded } = build.factory;
    list.push([
      payWeight(12, loansNeeded),
      () => ({
        kind: "build",
        building: "factory",
        color: rng.pick(colors),
        ...withLoans(loansFor(rng, moves, cost, borrower)),
      }),
    ]);
  }
  if (build.warehouse) {
    const { cost, loansNeeded } = build.warehouse;
    list.push([
      payWeight(6, loansNeeded),
      () => ({
        kind: "build",
        building: "warehouse",
        ...withLoans(loansFor(rng, moves, cost, borrower)),
      }),
    ]);
  }
  if (produce) {
    list.push([
      // A Produce that yields nothing stays possible but rare: it only burns the wage and an action.
      payWeight(produce.count > 0 ? 60 : 1, produce.loansNeeded),
      () => {
        const colors = rng.pick(produce.sets);
        const produced = emptyCounts();
        for (const c of colors) produced[c] += 1;
        const factoryLots = randomArrangement(rng, add(totals(me.factoryLots), produced), 4);
        const loans = loansFor(rng, moves, produce.wage, borrower);
        return { kind: "produce", colors, factoryLots, ...withLoans(loans) } as TurnChoice;
      },
    ]);
  }
  if (factoryPurchase) {
    list.push([
      purchaseWeight(factoryPurchase.sellers, 25),
      () => {
        // Without loans, only a seller with something affordable from cash.
        const seller = rng.pick(
          rng.loans ? factoryPurchase.sellers : factoryPurchase.sellers.filter(withinCash),
        );
        const { bought, price } = randomPurchase(
          rng,
          seller,
          4,
          spendable(seller),
          factoryPurchase.harborSpace,
        );
        const harborLots = randomArrangement(rng, add(totals(me.harborLots), totals(bought)), 5);
        const loans = loansFor(rng, moves, price, borrower);
        return {
          kind: "factoryPurchase",
          from: seller.player,
          bought,
          harborLots,
          ...withLoans(loans),
        } as TurnChoice;
      },
    ]);
  }
  if (harborPurchase) {
    list.push([
      purchaseWeight([harborPurchase.seller], 20),
      () => {
        const { seller, shipSpace } = harborPurchase;
        const { bought, price } = randomPurchase(rng, seller, 5, spendable(seller), shipSpace);
        const loans = loansFor(rng, moves, price, borrower);
        return { kind: "harborPurchase", bought, ...withLoans(loans) } as TurnChoice;
      },
    ]);
  }
  for (const district of moves.reprice) {
    list.push([
      2,
      () => {
        const contents = totals(district === "factory" ? me.factoryLots : me.harborLots);
        const lots = randomArrangement(rng, contents, district === "factory" ? 4 : 5);
        return { kind: "reprice", district, lots } as TurnChoice;
      },
    ]);
  }
  const cargo = COLOR_ORDER.reduce((n, c) => n + me.ship.cargo[c], 0);
  // Leave a harbor or the Bank for the ocean on the way to the island with cargo, and leave the
  // island after a delivery.
  const leave = me.ship.location === "island" ? 30 : cargo > 0 ? 8 + 4 * cargo : 6;
  if (sail?.ocean) list.push([leave, () => ({ kind: "sail", to: "ocean" })]);
  // In the game-end turn a last delivery is worth a lot (R-RULE-15): take it when it is there.
  const lastChance = seat.gameEndTriggered ? 200 : 0;
  if (sail?.island) {
    list.push([15 + 10 * cargo + lastChance, () => ({ kind: "sail", to: "island" })]);
  }
  if (sail && sail.harbors.length > 0) {
    list.push([
      10,
      () => {
        const seller = rng.pick(sail.harbors);
        const canBuy =
          sail.shipSpace > 0 &&
          seller.lots.some((lot) => lot.price <= (rng.loans ? moves.budget : moves.cash)) &&
          rng.chance(80);
        if (!canBuy) return { kind: "sail", to: { harbor: seller.player } };
        const { bought, price } = randomPurchase(rng, seller, 5, spendable(seller), sail.shipSpace);
        const purchase = { bought, ...withLoans(loansFor(rng, moves, price, borrower)) };
        return { kind: "sail", to: { harbor: seller.player }, purchase } as TurnChoice;
      },
    ]);
  }
  if (sail?.bank) {
    const { holdingArea, maxLoad } = sail.bank;
    list.push([
      2,
      () => {
        const load = emptyCounts();
        let room = rng.int(maxLoad + 1);
        for (const c of COLOR_ORDER) {
          const n = Math.min(room, rng.int(holdingArea[c] + 1));
          load[c] = n;
          room -= n;
        }
        return { kind: "sail", to: "bank", load } as TurnChoice;
      },
    ]);
  }
  // Without loans, only lots whose minimum bid needs no loan.
  const bank = moves.callBank && {
    ...moves.callBank,
    lots: moves.callBank.lots.filter(
      (l) => l.lotKind === "cash" || rng.loans || l.minBid <= moves.cash,
    ),
  };
  if (bank && bank.lots.length > 0) {
    list.push([15, () => randomCallBank(rng, moves, bank, borrower)]);
  }
  return list;
}

/**
 * A random Call Bank on a random lot of `bank` (already filtered for the no-loans mode): a cash
 * bid a little above the minimum (within cash, or with loans for a borrower or when only a loan
 * makes it affordable), or a container bid of a few more containers than the minimum, taken from
 * random lots of both districts.
 */
function randomCallBank(
  rng: Rng,
  moves: TurnMoves,
  bank: CallBankMoves,
  borrower: boolean,
): TurnChoice {
  const target = rng.pick(bank.lots);
  if (target.lotKind === "container") {
    // A loan only for a borrower, or when only a loan makes the minimum bid affordable.
    const limit = rng.loans && (borrower || target.minBid > moves.cash) ? moves.budget : moves.cash;
    const cash = target.minBid + rng.int(Math.min(4, limit - target.minBid) + 1);
    const loans = loansNeededFor(moves.cash, cash);
    return { kind: "callBank", lotKind: "container", lot: target.lot, cash, ...withLoans(loans) };
  }
  const { biddable } = bank;
  const units: { district: "factory" | "harbor"; lot: number; color: Color }[] = [];
  for (const district of ["factory", "harbor"] as const) {
    biddable[district].forEach((lot, i) => {
      for (const color of COLOR_ORDER)
        for (let n = 0; n < lot[color]; n++) units.push({ district, lot: i, color });
    });
  }
  shuffleInPlace(rng, units);
  const size = target.minBid + rng.int(Math.min(2, units.length - target.minBid) + 1);
  const containers: TileContainers = {
    factory: Array.from({ length: 4 }, emptyCounts) as TileContainers["factory"],
    harbor: Array.from({ length: 5 }, emptyCounts) as TileContainers["harbor"],
  };
  for (const unit of units.slice(0, size)) {
    const lot = containers[unit.district][unit.lot];
    if (lot) lot[unit.color] += 1;
  }
  return { kind: "callBank", lotKind: "cash", lot: target.lot, containers };
}

function shuffleInPlace<T>(rng: Rng, items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [items[i], items[j]] = [items[j] as T, items[i] as T];
  }
}

/** A random re-placement of the returned containers within their districts (pg. 13). */
function randomReturnPlacement(moves: ReturnPlacementMoves, rng: Rng): ReturnPlacementChoice {
  if (rng.chance(20)) return moves.default;
  return {
    kind: "returnPlacement",
    placement: {
      factory: randomArrangement(rng, totals(moves.returned.factory), 4),
      harbor: randomArrangement(rng, totals(moves.returned.harbor), 5),
    },
  };
}

/** A random order of the paid colours (pg. 15). */
function randomBankPlacement(moves: BankPlacementMoves, rng: Rng): BankPlacementChoice {
  if (rng.chance(20)) return moves.default;
  const order = [...moves.default.paymentOrder];
  shuffleInPlace(rng, order);
  return { kind: "bankPlacement", paymentOrder: order };
}

/** A random legal choice for an open seizure decision: the timeout default a fifth of the time. */
function randomSeizureChoice(moves: SeizureMoves, rng: Rng): SeizureChoice {
  return rng.chance(20) ? moves.default : rng.pick(moves.choices);
}

/**
 * A random sealed amount within `moves`: $0, the most the hand holds, the most with every loan,
 * or anything up to the hand; sometimes with a loan that is not needed. The loans are the fewest
 * that cover the amount, plus the extra one.
 */
function randomSealed(rng: Rng, moves: SealedBidMoves): { amount: number; loans?: number } {
  const { cash, maxAmount, loans } = moves;
  const roll = rng.int(100);
  let amount: number;
  if (roll < 25) amount = 0;
  else if (roll < 35) amount = cash;
  else if (roll < 45 && rng.loans) amount = maxAmount;
  else amount = rng.int(cash + 1);
  const needed = loansNeededFor(cash, amount);
  const extra = rng.loans && needed < loans.available && rng.chance(10) ? 1 : 0;
  return { amount, ...withLoans(needed + extra) };
}

function randomDeliveryBid(moves: DeliveryBidMoves, rng: Rng): DeliveryBidChoice {
  if (rng.chance(15)) return moves.default;
  return { kind: "deliveryBid", ...randomSealed(rng, moves) };
}

function randomRunoffBid(moves: RunoffBidMoves, rng: Rng): RunoffBidChoice {
  if (rng.chance(15)) return moves.default;
  return { kind: "runoffBid", ...randomSealed(rng, moves) };
}

function randomSellerChoice(moves: SellerMoves, rng: Rng): SellerChoice {
  if (rng.chance(15)) return moves.default;
  const { buyout } = moves;
  if (buyout && rng.chance(buyout.loansNeeded > 0 ? (rng.loans ? 50 : 0) : 30)) {
    const extra = rng.loans && buyout.loansNeeded < moves.loans.available && rng.chance(10);
    return { kind: "seller", action: "buyout", ...withLoans(buyout.loansNeeded + (extra ? 1 : 0)) };
  }
  // Sometimes a loan rides along with the accept (R-AUC-6), only when the player may borrow.
  const loan = withLoans(rng.loans && moves.loans.available > 0 && rng.chance(10) ? 1 : 0);
  if (moves.accept.winnerRequired || rng.chance(20)) {
    return { kind: "seller", action: "accept", winner: rng.pick(moves.accept.winners), ...loan };
  }
  return { kind: "seller", action: "accept", ...loan };
}

/** The moves of the open decision `decision`, from the engine's helpers (as a view lists them). */
function movesOf(state: GameState, decision: Decision): OwnDecision {
  const missing = (): never => {
    throw new Error(`no moves for decision ${decision.id} (${decision.kind})`);
  };
  const { id, player } = decision;
  switch (decision.kind) {
    case "turn":
      return { id, kind: "turn", moves: legalMoves(state, id) ?? missing() };
    case "deliveryBid":
      return { id, kind: "deliveryBid", moves: deliveryBidMoves(state, id, player) ?? missing() };
    case "runoffBid":
      return { id, kind: "runoffBid", moves: runoffBidMoves(state, id, player) ?? missing() };
    case "sellerDecision":
      return { id, kind: "sellerDecision", moves: sellerMoves(state, id, player) ?? missing() };
    case "seizure":
      return { id, kind: "seizure", moves: seizureMoves(state, id) ?? missing() };
    case "returnPlacement":
      return { id, kind: "returnPlacement", moves: returnPlacementMoves(state, id) ?? missing() };
    case "bankPlacement":
      return { id, kind: "bankPlacement", moves: bankPlacementMoves(state, id) ?? missing() };
    case "roundClose":
      return missing();
  }
}

/**
 * A random legal choice for one open decision, from its moves and the seat's own board only: what
 * a client has in its view. The state-driven and the view-driven players share it.
 */
export function chooseFor(decision: OwnDecision, seat: Seat, rng: Rng): Choice {
  switch (decision.kind) {
    case "deliveryBid":
      return randomDeliveryBid(decision.moves, rng);
    case "runoffBid":
      return randomRunoffBid(decision.moves, rng);
    case "sellerDecision":
      return randomSellerChoice(decision.moves, rng);
    case "seizure":
      return randomSeizureChoice(decision.moves, rng);
    case "returnPlacement":
      return randomReturnPlacement(decision.moves, rng);
    case "bankPlacement":
      return randomBankPlacement(decision.moves, rng);
    case "turn":
      return randomTurnMove(seat, decision.moves, rng);
  }
}

/**
 * The open decisions a deadline could resolve now, as the server orders them: a sealed round's
 * roundClose only once no bid of its round is open (its bids share its deadline and have lower
 * ids, so the server times them out first, R-AUC-7).
 */
export function timeoutCandidates(state: GameState): Decision[] {
  const open = state.openDecisions.filter((d) => d.kind !== "roundClose");
  return open.length > 0 ? open : [...state.openDecisions];
}

/**
 * A random legal choice for a random open decision (a turn move or an out-of-turn choice). Only
 * a delivery auction opens several decisions at once. A sealed round's roundClose is resolved
 * (as the server does at the round's close time) once no bid of the round is open.
 */
export function randomChoice(state: GameState, rng: Rng): { decisionId: number; choice: Choice } {
  const open = state.openDecisions.filter((d) => d.kind !== "roundClose");
  const close = state.openDecisions.find((d) => d.kind === "roundClose");
  if (open.length === 0 && close) return { decisionId: close.id, choice: { kind: "roundClose" } };
  const decision = open.length > 1 ? rng.pick(open) : open[0];
  if (!decision) throw new Error("no open decision");
  const choice = chooseFor(movesOf(state, decision), seatOf(state, decision.player), rng);
  return { decisionId: decision.id, choice };
}

function randomTurnMove(seat: Seat, moves: TurnMoves, rng: Rng): TurnChoice {
  const list = candidates(seat, moves, rng).filter(([weight]) => weight > 0);
  const total = list.reduce((sum, [w]) => sum + w, 0);
  let roll = rng.int(total);
  for (const [weight, make] of list) {
    if (roll < weight) return make();
    roll -= weight;
  }
  throw new Error("unreachable");
}

/** A random legal choice for the open turn decision. */
export function randomTurnChoice(
  state: GameState,
  rng: Rng,
): { decisionId: number; choice: TurnChoice } {
  const [decision] = state.openDecisions;
  if (!decision) throw new Error("no open decision");
  const moves = legalMoves(state, decision.id);
  if (!moves) throw new Error(`decision ${decision.id} is not a turn decision`);
  return {
    decisionId: decision.id,
    choice: randomTurnMove(seatOf(state, decision.player), moves, rng),
  };
}

/** One random choice for every move kind legalMoves offers (one per candidate), for consistency checks. */
export function everyCandidateChoice(state: GameState, rng: Rng): TurnChoice[] {
  const [decision] = state.openDecisions;
  const moves = decision && legalMoves(state, decision.id);
  if (!decision || !moves) return [];
  return candidates(seatOf(state, decision.player), moves, rng)
    .filter(([weight]) => weight > 0)
    .map(([, make]) => make());
}

export interface Step {
  before: GameState;
  decisionId: number;
  choice: Choice;
}

/**
 * Plays a random game from `createGame(config)` for up to `maxSteps` resolutions or until it
 * finishes; `onStep` sees every step before it is resolved and may check anything about it.
 */
export function playRandomGame(
  config: GameConfig,
  driverSeed: number,
  maxSteps: number,
  onStep: (step: Step) => GameState = (step) =>
    resolve(step.before, step.decisionId, step.choice, "player").state,
  options: { loans?: boolean } = {},
): { state: GameState; steps: number } {
  const rng = new Rng(driverSeed, options);
  let state = createGame(config);
  let steps = 0;
  while (state.phase !== "finished" && steps < maxSteps) {
    const { decisionId, choice } = randomChoice(state, rng);
    state = onStep({ before: state, decisionId, choice });
    steps += 1;
  }
  return { state, steps };
}
