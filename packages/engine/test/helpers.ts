import { expect } from "vitest";
import {
  type BankAuction,
  type Color,
  checkInvariants,
  createGame,
  emptyFactoryLots,
  emptyHarborLots,
  findViolations,
  type GameState,
  type InvariantName,
  InvariantViolation,
  type PlayerState,
  type TileContainers,
} from "../src/index.js";

/**
 * A 3-player game in player 0's turn; player 0 has a red factory, player 1 green, player 2 blue,
 * each with one container of that colour in its $2 factory lot.
 */
export function game(): GameState {
  const state = createGame({ players: 3, length: "standard", seed: 11 });
  const colors: Color[] = ["red", "green", "blue"];
  state.players.forEach((p, i) => {
    const color = colors[i] ?? "red";
    const old = p.factories[0] ?? "red";
    state.supply.factories[old] += 1;
    state.supply.factories[color] -= 1;
    state.supply.containers[old] += 1;
    state.supply.containers[color] -= 1;
    p.factories = [color];
    p.factoryLots = emptyFactoryLots();
    p.factoryLots[1][color] = 1;
  });
  state.turn.activePlayer = 0;
  state.openDecisions = [{ id: 0, kind: "turn", player: 0 }];
  return state;
}

export function player(state: GameState, id: number): PlayerState {
  const p = state.players[id];
  if (!p) throw new Error(`no player ${id}`);
  return p;
}

export function violated(state: GameState): InvariantName[] {
  return [...new Set(findViolations(state).map((v) => v.invariant))].sort();
}

export function expectValid(state: GameState): void {
  expect(findViolations(state)).toEqual([]);
}

export function expectOnly(state: GameState, ...names: InvariantName[]): void {
  expect(violated(state)).toEqual([...names].sort());
  expect(() => checkInvariants(state)).toThrow(InvariantViolation);
}

export function tileOf(): TileContainers {
  return { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
}

export function addAuction(state: GameState, auction: BankAuction): void {
  state.bank.auctionTokens -= 1;
  state.bank.auctions.push(auction);
}

/** Player 2 bids its blue factory container (lot $2) on cash lot III. */
export function withContainerBid(state: GameState): GameState {
  const p = player(state, 2);
  p.factoryLots[1].blue -= 1;
  p.reserveTokens.factory[1] = 1;
  const containers = tileOf();
  containers.factory[1].blue = 1;
  addAuction(state, { lotKind: "cash", lot: 2, holder: 2, containers });
  return state;
}

/** Replaces every open decision with `decisions` and moves the id counter past them. */
/**
 * Sets the open decisions. A delivery bidder's recorded decision id follows its open `deliveryBid`
 * or `runoffBid` decision (the invariants tie the two together).
 */
export function openOnly(state: GameState, ...decisions: GameState["openDecisions"]): GameState {
  state.openDecisions = decisions;
  state.nextDecisionId = Math.max(0, ...decisions.map((d) => d.id)) + 1;
  // A sealed round closes with its roundClose; without one, on its last bid (closeOnLastBid).
  if (state.delivery) {
    state.delivery.closeDecision = decisions.find((d) => d.kind === "roundClose")?.id ?? null;
  }
  for (const d of decisions) {
    const bidder = state.delivery?.bidders.find((b) => b.player === d.player);
    if (bidder && d.kind === "deliveryBid") bidder.bidDecision = d.id;
    if (bidder && d.kind === "runoffBid" && state.delivery?.runoffBidders.includes(d.player)) {
      bidder.runoffDecision = d.id;
    }
  }
  return state;
}

/**
 * Player 0, made active, has sailed 2 white containers to Container Island; every opponent has an
 * open delivery bid decision, and the seller the round's roundClose (id: the player count).
 */
export function withDelivery(state: GameState): GameState {
  const seller = player(state, 0);
  state.supply.containers.white -= 2;
  seller.ship = { location: "island", cargo: { ...seller.ship.cargo, white: 2 } };
  state.turn.activePlayer = 0;
  state.turn.actionsUsed = 1;
  const opponents = state.players.slice(1).map((p) => p.id);
  state.delivery = {
    seller: 0,
    phase: "bidding",
    // Each bidder's decision id is its player id (see `openOnly` below).
    bidders: opponents.map((id) => ({
      player: id,
      bidDecision: id,
      bid: null,
      bidLoans: 0,
      runoffDecision: null,
      runoffBid: null,
      runoffLoans: 0,
      escrow: 0,
    })),
    runoffBidders: [],
    finalists: [],
    closeDecision: null,
  };
  return openOnly(
    state,
    ...opponents.map((id) => ({ id, kind: "deliveryBid" as const, player: id })),
    { id: state.players.length, kind: "roundClose", player: 0 },
  );
}

/**
 * Sets the delivery bids (players 1, 2, ... in order) and runoff bids, escrowing each from hand.
 * `null` leaves a bid unmade.
 */
export function setBids(
  state: GameState,
  bids: readonly (number | null)[],
  runoffBids: readonly (number | null)[] = [],
): GameState {
  state.delivery?.bidders.forEach((b, i) => {
    b.bid = bids[i] ?? null;
    b.runoffBid = runoffBids[i] ?? null;
    b.escrow = (b.bid ?? 0) + (b.runoffBid ?? 0);
    player(state, b.player).cash -= b.escrow;
  });
  return state;
}
