// The dead economy (R-RULE-36, decided by the owner 2026-11-18): a state in play from which no
// player can ever again take a move that leads toward the game end. The game then ends at once
// and is scored normally (turn.ts checks at every turn boundary).
//
// Why nothing can change, from the engine's own legality rules (legal.ts, interest.ts):
// - cash in hand is $0 and no loan is available, so every payment is out of reach: Produce (the $1
//   wage), Build (at least $4: the free slots are the starting factory and warehouse), a purchase,
//   a cash bid at the Bank (at least $1, R-RULE-8a) and repaying a loan;
// - no container is in any factory or harbor district, ship or holding area, so nothing can be
//   bought, bid at the Bank (a container bid needs at least 1, R-RULE-8a), loaded at the Bank or
//   delivered (Container Island needs cargo, R-RULE-4);
// - no Bank auction is active (no bid tile, so no reserve token either), so nobody wins Bank cash
//   or containers at a turn start, and no delivery auction is in progress;
// - interest then goes unpaid: forced loans are impossible at the limit, so it defaults, and a
//   default only seizes scoring-area containers into the Bank container lots (which nobody can bid
//   for) and forgives the rest (pg. 17). The supply never empties, so the game could not end.
// Containers in scoring areas, on the Bank container lots and cash on the Bank cash lots may
// remain: nobody can reach them.

import { sumCounts, sumLots } from "./counts.js";
import { loansAvailable } from "./loans.js";
import type { GameEndReason, GameState, PlayerState } from "./types.js";

/** No cash in hand, no loan left to take, and no container outside the scoring area. */
function stranded(p: PlayerState): boolean {
  return (
    p.cash === 0 &&
    loansAvailable(p) === 0 &&
    sumLots(p.factoryLots) === 0 &&
    sumLots(p.harborLots) === 0 &&
    sumCounts(p.ship.cargo) === 0 &&
    sumCounts(p.holdingArea) === 0
  );
}

/**
 * The dead-economy facts, whatever the phase: no auction of any kind, every player stranded. (A
 * delivery auction keeps the seller's cargo on its ship until it settles, so the ship condition
 * already excludes one; the explicit check keeps the game end away from an open auction.)
 */
export function deadEconomyFacts(state: GameState): boolean {
  return (
    state.delivery === null && state.bank.auctions.length === 0 && state.players.every(stranded)
  );
}

/**
 * True when the game is in play and no player can ever again take a move toward the game end
 * (R-RULE-36): every player has $0 in hand and is at the loan limit, no container is on any board
 * outside the scoring areas, and no Bank or delivery auction is active.
 */
export function isDeadEconomy(state: GameState): boolean {
  return state.phase === "playing" && deadEconomyFacts(state);
}

/**
 * Why a game that is ending or finished ended: the supply ran out of 2 colours in the last turn,
 * which was completed (pg. 18, R-RULE-15), or else the economy died (R-RULE-36). The last turn's
 * state keeps the trigger: no turn starts after it.
 */
export function gameEndReason(state: GameState): GameEndReason {
  return state.turn.gameEndTriggered ? "supplyExhausted" : "deadEconomy";
}
