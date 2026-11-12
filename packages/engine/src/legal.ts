// What the active player can do with an open turn decision: which moves are available and the
// parameters needed to build a legal choice. Consistent with validate(): a choice built from these
// options (and any arrangement of the resulting district contents) is accepted.

import { buildableFactoryColors, nextFactoryCost, nextWarehouseCost } from "./actions/build.js";
import { produceOptions } from "./actions/produce.js";
import { dockedAt } from "./actions/purchase.js";
import { factorySpace, harborSpace, playerAt, playerOnRight, shipSpace } from "./board.js";
import { sumCounts } from "./counts.js";
import { cloneJson } from "./lots.js";
import { ACTIONS_PER_TURN, FACTORY_LOT_PRICES, HARBOR_LOT_PRICES, UNION_WAGE } from "./rules.js";
import type { Color, ColorCounts, District, GameState, PlayerId, PlayerState } from "./types.js";

/** One non-empty lot of an opponent's district. */
export interface LotOffer {
  /** Lot index into the district's lots. */
  lot: number;
  price: number;
  containers: ColorCounts;
}

export interface SellerOffer {
  player: PlayerId;
  /** The non-empty lots, cheapest first. */
  lots: LotOffer[];
}

export interface TurnMoves {
  decisionId: number;
  player: PlayerId;
  actionsLeft: number;
  /** Cash in hand: every payment comes from it (R-RULE-23). */
  cash: number;
  /** Always available (R-RULE-25). */
  endTurn: true;
  build: {
    factory: { cost: number; colors: Color[] } | null;
    warehouse: { cost: number } | null;
  };
  /** `sets` lists every colour set that may be produced; each has `count` colours. */
  produce: {
    wage: number;
    wageTo: PlayerId;
    count: number;
    sets: Color[][];
    factorySpace: number;
  } | null;
  /** Opponents with at least 1 affordable container; buy up to `harborSpace`. */
  factoryPurchase: { harborSpace: number; sellers: SellerOffer[] } | null;
  /** The harbor the ship is docked at, if it has an affordable container and the ship has room. */
  harborPurchase: { seller: SellerOffer; shipSpace: number } | null;
  /** Reprice may be taken on either district, even an empty one (a no-op). */
  reprice: District[];
  sail: {
    ocean: boolean;
    /** Opponents' harbors reachable from the ocean, with what an anchor purchase could buy. */
    harbors: SellerOffer[];
    /** The Bank, reachable from the ocean: load up to `maxLoad` of `holdingArea`. */
    bank: { holdingArea: ColorCounts; maxLoad: number } | null;
    /** Free ship capacity for an anchor purchase or load. */
    shipSpace: number;
  } | null;
}

function offer(
  player: PlayerState,
  lots: readonly ColorCounts[],
  prices: readonly number[],
): SellerOffer {
  const offers: LotOffer[] = [];
  lots.forEach((containers, lot) => {
    if (sumCounts(containers) > 0) {
      offers.push({ lot, price: prices[lot] ?? 0, containers: cloneJson(containers) });
    }
  });
  return { player: player.id, lots: offers };
}

function cheapest(seller: SellerOffer): number {
  return Math.min(...seller.lots.map((l) => l.price));
}

function affordable(seller: SellerOffer, cash: number): boolean {
  return seller.lots.length > 0 && cheapest(seller) <= cash;
}

/** The moves for the open turn decision `decisionId`, or null if it is not an open turn decision. */
export function legalMoves(state: GameState, decisionId: number): TurnMoves | null {
  const decision = state.openDecisions.find((d) => d.id === decisionId);
  if (decision?.kind !== "turn") return null;
  const player = playerAt(state, decision.player);
  const actionsLeft = Math.max(0, ACTIONS_PER_TURN - state.turn.actionsUsed);
  const base = {
    decisionId,
    player: player.id,
    actionsLeft,
    cash: player.cash,
    endTurn: true as const,
  };
  if (actionsLeft === 0) {
    const none = { build: { factory: null, warehouse: null }, reprice: [] };
    return {
      ...base,
      ...none,
      produce: null,
      factoryPurchase: null,
      harborPurchase: null,
      sail: null,
    };
  }
  return {
    ...base,
    build: buildMoves(state, player),
    produce: produceMoves(state, player),
    factoryPurchase: factoryPurchaseMoves(state, player),
    harborPurchase: harborPurchaseMoves(state, player),
    reprice: ["factory", "harbor"],
    sail: sailMoves(state, player),
  };
}

function buildMoves(state: GameState, player: PlayerState): TurnMoves["build"] {
  const factoryCost = nextFactoryCost(player);
  const colors = buildableFactoryColors(state, player);
  const warehouseCost = nextWarehouseCost(player);
  return {
    factory:
      factoryCost !== null && factoryCost <= player.cash && colors.length > 0
        ? { cost: factoryCost, colors }
        : null,
    warehouse:
      warehouseCost !== null && warehouseCost <= player.cash && state.supply.warehouses > 0
        ? { cost: warehouseCost }
        : null,
  };
}

function produceMoves(state: GameState, player: PlayerState): TurnMoves["produce"] {
  if (state.turn.produced || player.cash < UNION_WAGE) return null;
  const options = produceOptions(state, player);
  if (options.sets.length === 0) return null;
  return {
    wage: UNION_WAGE,
    wageTo: playerOnRight(state, player.id),
    count: options.count,
    sets: options.sets,
    factorySpace: Math.max(0, factorySpace(player)),
  };
}

function factoryPurchaseMoves(state: GameState, player: PlayerState): TurnMoves["factoryPurchase"] {
  const space = harborSpace(player);
  if (space < 1) return null;
  const sellers = state.players
    .filter((p) => p.id !== player.id)
    .map((p) => offer(p, p.factoryLots, FACTORY_LOT_PRICES))
    .filter((s) => affordable(s, player.cash));
  return sellers.length > 0 ? { harborSpace: space, sellers } : null;
}

function harborPurchaseMoves(state: GameState, player: PlayerState): TurnMoves["harborPurchase"] {
  const at = dockedAt(player);
  const space = shipSpace(player);
  if (at === null || space < 1) return null;
  const owner = playerAt(state, at);
  const seller = offer(owner, owner.harborLots, HARBOR_LOT_PRICES);
  return affordable(seller, player.cash) ? { seller, shipSpace: space } : null;
}

function sailMoves(state: GameState, player: PlayerState): TurnMoves["sail"] {
  const space = shipSpace(player);
  if (player.ship.location !== "ocean") {
    return { ocean: true, harbors: [], bank: null, shipSpace: space };
  }
  // Container Island is not offered in this engine version (scope.ts).
  const harbors = state.players
    .filter((p) => p.id !== player.id)
    .map((p) => offer(p, p.harborLots, HARBOR_LOT_PRICES));
  const maxLoad = Math.min(space, sumCounts(player.holdingArea));
  return {
    ocean: false,
    harbors,
    bank: { holdingArea: cloneJson(player.holdingArea), maxLoad },
    shipSpace: space,
  };
}
