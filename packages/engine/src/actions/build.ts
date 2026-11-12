// Build action (pg. 8): pay the next slot's cost to the supply and take a building from it.

import { playerAt } from "../board.js";
import {
  COLORS,
  FACTORY_BUILD_COSTS,
  MAX_FACTORIES,
  MAX_WAREHOUSES,
  WAREHOUSE_BUILD_COSTS,
} from "../rules.js";
import type { BuildChoice, Color, GameEventBody, GameState, PlayerState } from "../types.js";

/** The cost of the player's next factory, or null at the maximum of 4 (pg. 5 C). */
export function nextFactoryCost(player: PlayerState): number | null {
  return FACTORY_BUILD_COSTS[player.factories.length] ?? null;
}

/** The cost of the player's next warehouse, or null at the maximum of 5 (pg. 5 F). */
export function nextWarehouseCost(player: PlayerState): number | null {
  return WAREHOUSE_BUILD_COSTS[player.warehouses] ?? null;
}

/** Factory colours in the supply that the player does not own (pg. 8, R-RULE-21). */
export function buildableFactoryColors(state: GameState, player: PlayerState): Color[] {
  return COLORS.filter(
    (color) => state.supply.factories[color] > 0 && !player.factories.includes(color),
  );
}

export function checkBuild(
  state: GameState,
  player: PlayerState,
  choice: BuildChoice,
): string | null {
  if (choice.building === "factory") {
    const cost = nextFactoryCost(player);
    if (cost === null) return `you already have the maximum of ${MAX_FACTORIES} factories`;
    if (player.factories.includes(choice.color)) {
      return `you already have a ${choice.color} factory; your factories must all be different colours (pg. 5)`;
    }
    if (state.supply.factories[choice.color] < 1) {
      return `no ${choice.color} factory is left in the supply`;
    }
    return affordable(player, cost, "your next factory");
  }
  const cost = nextWarehouseCost(player);
  if (cost === null) return `you already have the maximum of ${MAX_WAREHOUSES} warehouses`;
  if (state.supply.warehouses < 1) return "no warehouse is left in the supply";
  return affordable(player, cost, "your next warehouse");
}

function affordable(player: PlayerState, cost: number, what: string): string | null {
  return player.cash < cost ? `${what} costs $${cost} and you have $${player.cash}` : null;
}

export function applyBuild(draft: GameState, id: number, choice: BuildChoice): GameEventBody[] {
  const player = playerAt(draft, id);
  // The cost is paid to the supply, not the Off-Shore Bank (pg. 8 IMPORTANT).
  if (choice.building === "factory") {
    const cost = nextFactoryCost(player) ?? 0;
    pay(draft, player, cost);
    draft.supply.factories[choice.color] -= 1;
    player.factories.push(choice.color);
    return [{ type: "built", player: id, building: "factory", color: choice.color, cost }];
  }
  const cost = nextWarehouseCost(player) ?? 0;
  pay(draft, player, cost);
  draft.supply.warehouses -= 1;
  player.warehouses += 1;
  return [{ type: "built", player: id, building: "warehouse", cost }];
}

function pay(draft: GameState, player: PlayerState, cost: number): void {
  player.cash -= cost;
  draft.supply.cash += cost;
}
