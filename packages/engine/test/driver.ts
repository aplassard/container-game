// A random player for property tests: from any state with an open turn decision it picks a random
// legal choice, using legalMoves plus random lot arrangements. It is biased toward producing and
// buying so that random games reach the game end. Later parts of the engine extend `candidates`
// with their moves and decision kinds.

import {
  type Color,
  type ColorCounts,
  createGame,
  emptyCounts,
  type GameConfig,
  type GameState,
  type LotOffer,
  legalMoves,
  type PrngState,
  randomInt,
  resolve,
  type SellerOffer,
  seedPrng,
  type TurnChoice,
  type TurnMoves,
} from "../src/index.js";

const COLOR_ORDER: readonly Color[] = ["red", "yellow", "green", "blue", "white"];

/** A mutable PRNG cursor over the engine's pure mulberry32. */
export class Rng {
  private state: PrngState;

  constructor(seed: number) {
    this.state = seedPrng(seed);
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
 * Buys a random affordable selection of at least 1 container from `seller`: containers in random
 * order, each taken while cash and space last. The cheapest affordable one is always reachable.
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
  return bought;
}

type Candidate = [weight: number, make: () => TurnChoice];

function candidates(state: GameState, moves: TurnMoves, rng: Rng): Candidate[] {
  const me = state.players[moves.player];
  if (!me) throw new Error("no active player");
  const list: Candidate[] = [[moves.actionsLeft === 0 ? 100 : 3, () => ({ kind: "endTurn" })]];
  const { build, produce, factoryPurchase, harborPurchase, sail } = moves;
  if (build.factory) {
    const { colors } = build.factory;
    list.push([12, () => ({ kind: "build", building: "factory", color: rng.pick(colors) })]);
  }
  if (build.warehouse) list.push([6, () => ({ kind: "build", building: "warehouse" })]);
  if (produce) {
    list.push([
      // A Produce that yields nothing stays possible but rare: it only burns the wage and an action.
      produce.count > 0 ? 60 : 1,
      () => {
        const colors = rng.pick(produce.sets);
        const produced = emptyCounts();
        for (const c of colors) produced[c] += 1;
        const factoryLots = randomArrangement(rng, add(totals(me.factoryLots), produced), 4);
        return { kind: "produce", colors, factoryLots } as TurnChoice;
      },
    ]);
  }
  if (factoryPurchase) {
    list.push([
      25,
      () => {
        const seller = rng.pick(factoryPurchase.sellers);
        const bought = randomPurchase(rng, seller, 4, moves.cash, factoryPurchase.harborSpace);
        const harborLots = randomArrangement(rng, add(totals(me.harborLots), totals(bought)), 5);
        return { kind: "factoryPurchase", from: seller.player, bought, harborLots } as TurnChoice;
      },
    ]);
  }
  if (harborPurchase) {
    list.push([
      20,
      () => {
        const { seller, shipSpace } = harborPurchase;
        const bought = randomPurchase(rng, seller, 5, moves.cash, shipSpace);
        return { kind: "harborPurchase", bought } as TurnChoice;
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
  if (sail?.ocean) list.push([6, () => ({ kind: "sail", to: "ocean" })]);
  if (sail && sail.harbors.length > 0) {
    list.push([
      10,
      () => {
        const seller = rng.pick(sail.harbors);
        const canBuy =
          sail.shipSpace > 0 &&
          seller.lots.some((lot) => lot.price <= moves.cash) &&
          rng.chance(80);
        if (!canBuy) return { kind: "sail", to: { harbor: seller.player } };
        const bought = randomPurchase(rng, seller, 5, moves.cash, sail.shipSpace);
        return { kind: "sail", to: { harbor: seller.player }, purchase: { bought } } as TurnChoice;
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
  return list;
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
  const list = candidates(state, moves, rng);
  const total = list.reduce((sum, [w]) => sum + w, 0);
  let roll = rng.int(total);
  for (const [weight, make] of list) {
    if (roll < weight) return { decisionId: decision.id, choice: make() };
    roll -= weight;
  }
  throw new Error("unreachable");
}

/** One random choice for every move kind legalMoves offers (one per candidate), for consistency checks. */
export function everyCandidateChoice(state: GameState, rng: Rng): TurnChoice[] {
  const [decision] = state.openDecisions;
  const moves = decision && legalMoves(state, decision.id);
  if (!moves) return [];
  return candidates(state, moves, rng).map(([, make]) => make());
}

export interface Step {
  before: GameState;
  decisionId: number;
  choice: TurnChoice;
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
    resolve(step.before, step.decisionId, step.choice).state,
): { state: GameState; steps: number } {
  const rng = new Rng(driverSeed);
  let state = createGame(config);
  let steps = 0;
  while (state.phase === "playing" && steps < maxSteps) {
    const { decisionId, choice } = randomTurnChoice(state, rng);
    state = onStep({ before: state, decisionId, choice });
    steps += 1;
  }
  return { state, steps };
}
