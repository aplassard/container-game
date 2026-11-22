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
//
// Idle seats (R-RULE-37, decided by the owner 2026-11-21): a seat that has missed its latest
// IDLE_AFTER_MISSED_TURNS turns counts as stranded, whatever it holds, so the same end comes when
// every other seat is stranded. Its turns would only ever be passes and its bids $0, so its cash
// never reaches anyone, and nobody stranded can buy its containers. If every seat is idle, this
// does not apply: only the supply or a dead economy of every seat ends the game.

import { sumCounts, sumLots } from "./counts.js";
import { loansAvailable } from "./loans.js";
import { IDLE_AFTER_MISSED_TURNS } from "./rules.js";
import type { GameEndReason, GameState, PlayerId, PlayerState } from "./types.js";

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

/** No Bank auction is active and no delivery auction is in progress. */
function noAuction(state: GameState): boolean {
  return state.delivery === null && state.bank.auctions.length === 0;
}

/**
 * The dead-economy facts, whatever the phase: no auction of any kind, every player stranded. (A
 * delivery auction keeps the seller's cargo on its ship until it settles, so the ship condition
 * already excludes one; the explicit check keeps the game end away from an open auction.)
 */
export function deadEconomyFacts(state: GameState): boolean {
  return noAuction(state) && state.players.every(stranded);
}

/**
 * The idle seats (R-RULE-37), in seat order: those whose latest IDLE_AFTER_MISSED_TURNS own turns
 * were all missed (`GameState.liveness`). None in a game replayed under `idleSeatsPlayOn`.
 */
export function idleSeats(state: GameState): PlayerId[] {
  if (state.idleSeatsPlayOn) return [];
  return state.players
    .filter((p) => (state.liveness.missedTurns[p.id] ?? 0) >= IDLE_AFTER_MISSED_TURNS)
    .map((p) => p.id);
}

/**
 * The idle-seat facts (R-RULE-37), whatever the phase: no auction of any kind, at least one seat
 * idle and at least one not, and every seat that is not idle stranded. The idle seats' own cash,
 * loans and containers do not count: none of it can reach a stranded player, who has no cash to
 * buy with, while the idle seat never moves its ship or its goods and bids only $0.
 */
export function idleSeatFacts(state: GameState): boolean {
  const idle = idleSeats(state);
  if (idle.length === 0 || idle.length === state.players.length) return false;
  return noAuction(state) && state.players.every((p) => idle.includes(p.id) || stranded(p));
}

/**
 * True when the game is in play and no player can ever again take a move toward the game end
 * (R-RULE-36): every player has $0 in hand and is at the loan limit, no container is on any board
 * outside the scoring areas, and no Bank or delivery auction is active. A seat that has stopped
 * taking its turns (idle, R-RULE-37) counts as stranded too, as long as some seat is not idle.
 */
export function isDeadEconomy(state: GameState): boolean {
  return state.phase === "playing" && (deadEconomyFacts(state) || idleSeatFacts(state));
}

/**
 * Why a game that is ending or finished ended: the supply ran out of 2 colours in the last turn,
 * which was completed (pg. 18, R-RULE-15), or else the economy died (R-RULE-36), or else no seat
 * still playing could act (R-RULE-37). The last turn's state keeps the trigger: no turn starts
 * after it, and the end of a dead economy changes nothing these facts read.
 */
export function gameEndReason(state: GameState): GameEndReason {
  if (state.turn.gameEndTriggered) return "supplyExhausted";
  return deadEconomyFacts(state) ? "deadEconomy" : "idleSeats";
}
