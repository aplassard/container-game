// Sail action (pg. 11): to the ocean from anywhere else, or from the ocean to an opponent's harbor
// or the Off-Shore Bank, with that location's free anchor action in the same choice (R-RULE-9).
// Sailing to Container Island is gated in scope.ts and never reaches this module (OfferedSail).

import { isSeat, playerAt, shipSpace } from "../board.js";
import { emptyCounts, sumCounts } from "../counts.js";
import { addCounts, countsWithin, describeCounts } from "../lots.js";
import { COLORS } from "../rules.js";
import type {
  ColorCounts,
  GameEventBody,
  GameState,
  PlayerId,
  PlayerState,
  SailChoice,
  ShipLocation,
} from "../types.js";
import { applyHarborPurchase, checkHarborPurchaseFrom } from "./purchase.js";

/** The Sail choices this engine version offers: everything but Container Island. */
export type OfferedSail = Exclude<SailChoice, { to: "island" }>;

export function describeLocation(location: ShipLocation): string {
  if (typeof location === "object") return `player ${location.harbor}'s harbor`;
  return { ocean: "the ocean", island: "Container Island", bank: "the Off-Shore Bank" }[location];
}

export function checkSail(
  state: GameState,
  player: PlayerState,
  choice: OfferedSail,
): string | null {
  const from = player.ship.location;
  if (choice.to === "ocean") {
    return from === "ocean" ? "your ship is already in the ocean" : null;
  }
  if (from !== "ocean") {
    // Moving between boards always goes through the ocean (pg. 11 TIP).
    return `your ship is at ${describeLocation(from)}: sail to the ocean first, then to ${describeLocation(choice.to)} (pg. 11)`;
  }
  if (choice.to === "bank") return checkLoad(player, choice.load ?? emptyCounts());
  const harbor = choice.to.harbor;
  if (!isSeat(state, harbor)) return `there is no player ${harbor}`;
  if (harbor === player.id) return "your ship can never enter your own harbor (pg. 6)";
  if (!choice.purchase) return null;
  return checkHarborPurchaseFrom(state, player, harbor, choice.purchase.bought, true);
}

/** Loading from the holding area on arrival at the Bank (pg. 11, R-RULE-9). */
function checkLoad(player: PlayerState, load: ColorCounts): string | null {
  if (!countsWithin(load, player.holdingArea)) {
    return `your holding area has ${describeCounts(player.holdingArea)}, you are loading ${describeCounts(load)}`;
  }
  const space = shipSpace(player);
  if (sumCounts(load) > space) {
    return `your ship has room for ${space} more container(s) (capacity 5, pg. 10), you are loading ${sumCounts(load)}`;
  }
  return null;
}

export function applySail(draft: GameState, id: PlayerId, choice: OfferedSail): GameEventBody[] {
  const player = playerAt(draft, id);
  const from = player.ship.location;
  const to: ShipLocation = choice.to;
  player.ship.location = to;
  const events: GameEventBody[] = [{ type: "sailed", player: id, from, to }];
  const load = choice.to === "bank" ? (choice.load ?? emptyCounts()) : emptyCounts();
  if (sumCounts(load) > 0) {
    for (const color of COLORS) player.holdingArea[color] -= load[color];
    player.ship.cargo = addCounts(player.ship.cargo, load);
    events.push({ type: "loaded", player: id, containers: load });
  }
  if (typeof choice.to === "object" && choice.purchase) {
    events.push(...applyHarborPurchase(draft, id, choice.to.harbor, choice.purchase.bought, true));
  }
  return events;
}
