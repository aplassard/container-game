// Produce action (pg. 8-9), once per turn: pay the union wage, produce, set factory prices.

import { emptyColors, factorySpace, playerAt, playerOnRight } from "../board.js";
import { countsOf } from "../counts.js";
import { addCounts, countsEqual, describeCounts, lotTotals } from "../lots.js";
import { COLORS, GAME_END_EMPTY_COLORS, UNION_WAGE } from "../rules.js";
import type { Color, GameEventBody, GameState, PlayerState, ProduceChoice } from "../types.js";

export interface ProduceOptions {
  /** Owned factory colours with at least 1 container in the supply. */
  available: Color[];
  /** How many containers must be produced (R-RULE-3). */
  count: number;
  /** Every colour set the player may produce, in the fixed colour order; empty if none may. */
  sets: Color[][];
}

/**
 * The production constraint (pg. 9, R-RULE-3): exactly n = min(free storage, available colours)
 * distinct available colours, where free storage counts reserve tokens (pg. 13). n may be 0
 * (R-RULE-2). After a Call Bank this turn, a set that would trigger the game end is not allowed
 * (owner decision R-RULE-7a).
 */
export function produceOptions(state: GameState, player: PlayerState): ProduceOptions {
  const available = player.factories.filter((color) => state.supply.containers[color] >= 1);
  const ordered = COLORS.filter((color) => available.includes(color));
  const count = Math.max(0, Math.min(factorySpace(player), ordered.length));
  const all = subsets(ordered, count);
  const sets = state.turn.calledBank ? all.filter((set) => !triggersGameEnd(state, set)) : all;
  return { available: ordered, count, sets };
}

/** Whether producing `colors` leaves the supply with 0 containers in at least 2 colours (pg. 18). */
export function triggersGameEnd(state: GameState, colors: readonly Color[]): boolean {
  const after = { ...state.supply.containers };
  for (const color of colors) after[color] -= 1;
  return emptyColors(after).length >= GAME_END_EMPTY_COLORS;
}

/** All `size`-element subsets of `items`, keeping their order. */
function subsets<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  if (items.length < size) return [];
  const [first, ...rest] = items as [T, ...T[]];
  return [...subsets(rest, size - 1).map((s) => [first, ...s]), ...subsets(rest, size)];
}

export function checkProduce(
  state: GameState,
  player: PlayerState,
  choice: ProduceChoice,
): string | null {
  if (state.turn.produced)
    return "you have already produced this turn (Produce is once per turn, pg. 7)";
  if (player.cash < UNION_WAGE) {
    return `you cannot pay the $${UNION_WAGE} union wage, so you cannot produce (pg. 9)`;
  }
  for (const color of choice.colors) {
    if (!player.factories.includes(color)) return `you have no ${color} factory`;
    if (state.supply.containers[color] < 1) return `the supply has no ${color} containers left`;
  }
  const options = produceOptions(state, player);
  if (choice.colors.length !== options.count) {
    return (
      `you must produce exactly ${options.count} container(s): as many as you can, one per ` +
      `factory with containers in the supply, up to your free factory storage of ` +
      `${Math.max(0, factorySpace(player))} (pg. 9)`
    );
  }
  if (state.turn.calledBank && triggersGameEnd(state, choice.colors)) {
    return options.sets.length > 0
      ? `producing ${choice.colors.join(", ")} would end the game, which you cannot do in a turn ` +
          `in which you called the Bank (R-RULE-7a); produce ${options.sets[0]?.join(", ")} instead`
      : "you cannot produce this turn: any Produce would end the game, and you have called the " +
          "Bank this turn (R-RULE-7a)";
  }
  // pg. 8 step 3: the new containers plus the old ones, arranged in any lots.
  const expected = addCounts(lotTotals(player.factoryLots), countsOf(choice.colors));
  const got = lotTotals(choice.factoryLots);
  if (!countsEqual(expected, got)) {
    return (
      `factoryLots must hold exactly your factory containers plus the produced ones ` +
      `(${describeCounts(expected)}), got ${describeCounts(got)}`
    );
  }
  return null;
}

export function applyProduce(draft: GameState, id: number, choice: ProduceChoice): GameEventBody[] {
  const player = playerAt(draft, id);
  const wageTo = playerOnRight(draft, id);
  player.cash -= UNION_WAGE;
  playerAt(draft, wageTo).cash += UNION_WAGE;
  for (const color of choice.colors) draft.supply.containers[color] -= 1;
  player.factoryLots = choice.factoryLots;
  draft.turn.produced = true;
  const events: GameEventBody[] = [
    { type: "wagePaid", from: id, to: wageTo, amount: UNION_WAGE },
    { type: "produced", player: id, colors: choice.colors, factoryLots: choice.factoryLots },
  ];
  // Only Produce takes containers from the supply during play, so the trigger is checked here
  // (pg. 18, R-RULE-7b, 7c).
  const empty = emptyColors(draft.supply.containers);
  if (!draft.turn.gameEndTriggered && empty.length >= GAME_END_EMPTY_COLORS) {
    draft.turn.gameEndTriggered = true;
    events.push({ type: "gameEndTriggered", player: id, emptyColors: empty });
  }
  return events;
}
