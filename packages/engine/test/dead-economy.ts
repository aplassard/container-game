// The "dead economy" of R-RULE-36: a state from which no move can lead to the game end, so a
// random game that hits its step cap must be in it. Shared by the full-game tests and their unit
// test.

import { type GameState, MAX_LOANS, type PlayerState, sumCounts, sumLots } from "../src/index.js";

/** No cash and no container on any board except the scoring area (which only a seizure takes). */
function broke(p: PlayerState): boolean {
  return (
    p.cash === 0 &&
    sumLots(p.factoryLots) + sumLots(p.harborLots) + sumCounts(p.ship.cargo) === 0 &&
    sumCounts(p.holdingArea) === 0
  );
}

/** During play, with no delivery auction and no active Bank auction (no bid tile held). */
function quiet(state: GameState): boolean {
  return state.phase === "playing" && state.delivery === null && state.bank.auctions.length === 0;
}

/**
 * R-RULE-36: every player has $0 in hand, is at 2 loans and has nothing on its boards outside the
 * scoring area, and no auction is active. Nothing but passing, sailing and empty reprices is left
 * (Produce needs the $1 wage, a purchase a seller with containers, Call Bank $1 or 1 container,
 * R-RULE-8a, Build cash); interest is forgiven every turn (pg. 17), so the game cannot end.
 */
export function deadEconomy(state: GameState): boolean {
  return quiet(state) && state.players.every((p) => broke(p) && p.loans === MAX_LOANS);
}

/**
 * The same state for the test driver's `loans: false` mode, whose players never borrow: dead only
 * for that driver, since a real player below 2 loans could borrow and produce (R-RULE-36).
 */
export function deadForNonBorrowingDriver(state: GameState): boolean {
  return quiet(state) && state.players.every(broke);
}
