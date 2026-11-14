// Final scoring (pg. 18-19, R-RULE-14): discard the most common colour, score Container Island by
// the secret scoring card, score leftover containers, repay loans, determine the winner.
//
// Scoring is a pure read of the finished state: nothing moves. The discarded containers stay in
// the scoring area and the payments are not taken from the supply; the breakdown says what the
// rulebook's steps would move (R-RULE-14 "Representation"). So the finished state still shows the
// scoring area as it was at the game end, which the final scoring screen needs (the pg. 19 example
// crosses out the discarded containers), and every conservation invariant holds unchanged.
//
// The breakdown reveals every player's scoring card and cash in hand. That is correct only once
// the game is finished: "each player reveals their final scoring card" and "counts up their total
// cash" (pg. 18).

import { sumCounts, sumLots } from "./counts.js";
import {
  COLORS,
  END_GAME_LOAN_COST,
  LEFTOVER_VALUE,
  SCORING_CARDS,
  SCORING_VALUES,
} from "./rules.js";
import type {
  ColorCounts,
  Discard,
  GameState,
  IslandRow,
  IslandScore,
  LeftoverLine,
  LeftoverScore,
  LoanScore,
  PlayerScore,
  PlayerState,
  Scores,
  ScoringCard,
  ScoringRow,
} from "./types.js";

/** The rows of a scoring card, top to bottom: $10, the two-value colour, $6, $4, $2 (pg. 18). */
export const SCORING_ROWS: readonly ScoringRow[] = ["ten", "twoValue", "six", "four", "two"];

/** The card with id `id` (R-RULE-31, RULINGS "Rules data"). */
export function scoringCard(id: number): ScoringCard {
  const card = SCORING_CARDS.find((c) => c.id === id);
  if (!card) throw new Error(`no scoring card ${id}`);
  return { ...card };
}

/** The value of one container of `row` on a card, given whether all 5 colours were collected. */
function rowValue(row: ScoringRow, allColors: boolean): number {
  switch (row) {
    case "ten":
      return SCORING_VALUES.ten;
    case "twoValue":
      return allColors ? SCORING_VALUES.twoValueFull : SCORING_VALUES.twoValueReduced;
    case "six":
      return SCORING_VALUES.six;
    case "four":
      return SCORING_VALUES.four;
    case "two":
      return SCORING_VALUES.two;
  }
}

/**
 * The discard of step 1 (pg. 18, R-RULE-14): the most common colour; on a tie the two-value
 * colour if it is tied, else the tied colour with the lowest card value. Null for an empty area.
 */
export function chooseDiscard(card: ScoringCard, area: ColorCounts): Discard | null {
  const most = Math.max(...COLORS.map((c) => area[c]));
  if (most === 0) return null;
  const tied = COLORS.filter((c) => area[c] === most);
  const only = tied[0];
  if (tied.length === 1 && only !== undefined) {
    return { color: only, count: most, tied, reason: "mostCommon", automatic: false };
  }
  if (tied.includes(card.twoValue)) {
    return { color: card.twoValue, count: most, tied, reason: "twoValueTied", automatic: false };
  }
  // Rows from the bottom ($2) up: the first tied colour is the one with the lowest value.
  const lowest = [...SCORING_ROWS].reverse().find((row) => tied.includes(card[row]));
  if (!lowest) throw new Error("unreachable: a tied colour has no row");
  return { color: card[lowest], count: most, tied, reason: "lowestValue", automatic: true };
}

/** Steps 1 and 2 (pg. 18): the discard, then the remaining containers by the card. */
export function scoreIsland(card: ScoringCard, area: ColorCounts): IslandScore {
  // The two-value check counts the colour discarded in step 1 (pg. 18, R-RULE-14).
  const allColors = COLORS.every((c) => area[c] > 0);
  const discard = chooseDiscard(card, area);
  const rows = SCORING_ROWS.map((row): IslandRow => {
    const color = card[row];
    const count = discard?.color === color ? 0 : area[color];
    const value = rowValue(row, allColors);
    return { row, color, count, value, total: count * value };
  });
  return {
    containers: { ...area },
    allColors,
    discard,
    rows,
    total: rows.reduce((sum, r) => sum + r.total, 0),
  };
}

function line(count: number, value: number): LeftoverLine {
  return { count, value, total: count * value };
}

/** Step 3 (pg. 18): every container not on Container Island, by location. */
export function scoreLeftovers(p: PlayerState): LeftoverScore {
  const ship = line(sumCounts(p.ship.cargo), LEFTOVER_VALUE.ship);
  const holdingArea = line(sumCounts(p.holdingArea), LEFTOVER_VALUE.holdingArea);
  const harbor = line(sumLots(p.harborLots), LEFTOVER_VALUE.harbor);
  const factory = line(sumLots(p.factoryLots), LEFTOVER_VALUE.factory);
  return {
    ship,
    holdingArea,
    harbor,
    factory,
    total: ship.total + holdingArea.total + harbor.total + factory.total,
  };
}

function scorePlayer(p: PlayerState): Omit<PlayerScore, "rank"> {
  const card = scoringCard(p.scoringCard);
  const island = scoreIsland(card, p.scoringArea);
  const leftovers = scoreLeftovers(p);
  const loans: LoanScore = {
    count: p.loans,
    perLoan: END_GAME_LOAN_COST,
    // 0 - x, not -x: a player without loans gets 0, not -0 (which JSON would not round-trip).
    total: 0 - END_GAME_LOAN_COST * p.loans,
  };
  return {
    player: p.id,
    card,
    cash: p.cash,
    island,
    leftovers,
    loans,
    total: p.cash + island.total + leftovers.total + loans.total,
    factoryContainers: sumLots(p.factoryLots),
  };
}

/**
 * Step 5 (pg. 18): highest total wins; a tie goes to the most containers in the factory district,
 * then the tied players share victory. Ranks are competition ranks (1, 1, 3, ...).
 */
function rank(scores: Omit<PlayerScore, "rank">[]): Scores {
  const beats = (a: Omit<PlayerScore, "rank">, b: Omit<PlayerScore, "rank">): boolean =>
    a.total > b.total || (a.total === b.total && a.factoryContainers > b.factoryContainers);
  const players = scores.map(
    (s): PlayerScore => ({ ...s, rank: 1 + scores.filter((o) => beats(o, s)).length }),
  );
  const ranking = [...players].sort((a, b) => a.rank - b.rank || a.player - b.player);
  return {
    players,
    ranking: ranking.map((p) => p.player),
    winners: players.filter((p) => p.rank === 1).map((p) => p.player),
  };
}

/**
 * The final scores (pg. 18-19, R-RULE-14), itemised per player for the final scoring screen.
 * Only for a finished game: the breakdown reveals every scoring card and cash total.
 */
export function finalScores(state: GameState): Scores {
  if (state.phase !== "finished") {
    throw new Error(`final scores are only known once the game is finished (phase ${state.phase})`);
  }
  // Active Bank auctions resolve before final scoring (pg. 18, R-RULE-15), and the game never
  // ends during a delivery auction (R-RULE-15): no cash or containers are left on a tile or in
  // escrow, so cash in hand and the board locations are everything a player owns.
  if (state.bank.auctions.length > 0) {
    throw new Error("final scoring with an active Bank auction (pg. 18)");
  }
  if (state.delivery !== null) throw new Error("final scoring during a delivery auction");
  return rank(state.players.map(scorePlayer));
}
