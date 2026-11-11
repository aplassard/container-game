// Read-only questions about a player's board and the supply, shared by the actions, legalMoves and
// the turn structure.

import { sumCounts, sumLots } from "./counts.js";
import { factoryStorageLimit, harborStorageLimit } from "./invariants.js";
import { COLORS, SHIP_CAPACITY } from "./rules.js";
import type { Color, ColorCounts, GameState, PlayerId, PlayerState } from "./types.js";

export function playerAt(state: GameState, id: PlayerId): PlayerState {
  const player = state.players[id];
  if (!player) throw new RangeError(`no player ${id}`);
  return player;
}

export function isSeat(state: GameState, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < state.players.length;
}

/** "The player on your right" is the previous player in turn order (R-RULE-1). */
export function playerOnRight(state: GameState, id: PlayerId): PlayerId {
  const n = state.players.length;
  return (id - 1 + n) % n;
}

/** The next player in turn order (clockwise, pg. 6). */
export function nextPlayer(state: GameState, id: PlayerId): PlayerId {
  return (id + 1) % state.players.length;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, n) => total + n, 0);
}

/** Free factory storage: the limit minus containers and reserve tokens (pg. 5, 13; R-RULE-3). */
export function factorySpace(player: PlayerState): number {
  return (
    factoryStorageLimit(player) - sumLots(player.factoryLots) - sum(player.reserveTokens.factory)
  );
}

/** Free harbor storage: the limit minus containers and reserve tokens (pg. 5, 13; R-RULE-10). */
export function harborSpace(player: PlayerState): number {
  return harborStorageLimit(player) - sumLots(player.harborLots) - sum(player.reserveTokens.harbor);
}

/** Free ship capacity (pg. 10). */
export function shipSpace(player: PlayerState): number {
  return SHIP_CAPACITY - sumCounts(player.ship.cargo);
}

/** Colours the supply has run out of (pg. 18). */
export function emptyColors(supply: ColorCounts): Color[] {
  return COLORS.filter((color) => supply[color] === 0);
}
