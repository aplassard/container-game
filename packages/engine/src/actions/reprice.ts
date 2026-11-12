// Reprice action (pg. 10): rearrange the containers of one district among its lots (R-RULE-11).
// Moving nothing, or repricing an empty district, is a legal wasted action (R-RULE-35).

import { playerAt } from "../board.js";
import { countsEqual, describeCounts, lotTotals } from "../lots.js";
import type { GameEventBody, GameState, PlayerId, PlayerState, RepriceChoice } from "../types.js";

export function checkReprice(player: PlayerState, choice: RepriceChoice): string | null {
  const current = choice.district === "factory" ? player.factoryLots : player.harborLots;
  const expected = lotTotals(current);
  const got = lotTotals(choice.lots);
  if (!countsEqual(expected, got)) {
    return `a Reprice only rearranges your ${choice.district} containers (${describeCounts(expected)}), got ${describeCounts(got)}`;
  }
  return null;
}

export function applyReprice(
  draft: GameState,
  id: PlayerId,
  choice: RepriceChoice,
): GameEventBody[] {
  const player = playerAt(draft, id);
  if (choice.district === "factory") {
    player.factoryLots = choice.lots;
    return [{ type: "repriced", player: id, district: "factory", lots: choice.lots }];
  }
  player.harborLots = choice.lots;
  return [{ type: "repriced", player: id, district: "harbor", lots: choice.lots }];
}
