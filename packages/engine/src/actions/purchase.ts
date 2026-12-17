// Factory Purchase (pg. 9) and Harbor Purchase (pg. 10), the latter also as the free anchor action
// of a Sail to an opponent's harbor (pg. 11). Lot prices are those at the moment of purchase
// (R-RULE-22); payments are cash from hand (R-RULE-23).

import { harborSpace, isSeat, playerAt, shipSpace } from "../board.js";
import { sumCounts, sumLots } from "../counts.js";
import {
  addCounts,
  countsEqual,
  countsWithin,
  describeCounts,
  lotsPrice,
  lotTotals,
  removeFromLots,
} from "../lots.js";
import { COLORS, FACTORY_LOT_PRICES, HARBOR_LOT_PRICES } from "../rules.js";
import type {
  ColorCounts,
  FactoryPurchaseChoice,
  GameEventBody,
  GameState,
  HarborLots,
  HarborPurchaseChoice,
  PlayerId,
  PlayerState,
} from "../types.js";

/** Why `seller` is not a player the buyer may buy from, or null. */
export function checkSeller(state: GameState, buyer: PlayerState, seller: number): string | null {
  if (!isSeat(state, seller)) return `there is no player ${seller}`;
  // "you can never buy or ship your own containers!" (pg. 4, R-RULE-10, R-RULE-30)
  if (seller === buyer.id) return "you cannot buy your own containers (pg. 4)";
  return null;
}

/** Why `bought` cannot be taken from the seller's `lots`, or null. */
function checkLots(
  bought: readonly ColorCounts[],
  lots: readonly ColorCounts[],
  prices: readonly number[],
  where: string,
): string | null {
  for (const [i, lot] of bought.entries()) {
    for (const color of COLORS) {
      const has = lots[i]?.[color] ?? 0;
      if (lot[color] > has) {
        return `${where} $${prices[i]} lot has ${has} ${color}, you are buying ${lot[color]}`;
      }
    }
  }
  return null;
}

function checkPrice(buyer: PlayerState, price: number): string | null {
  return price > buyer.cash ? `these containers cost $${price} and you have $${buyer.cash}` : null;
}

export function checkFactoryPurchase(
  state: GameState,
  buyer: PlayerState,
  choice: FactoryPurchaseChoice,
): string | null {
  const sellerProblem = checkSeller(state, buyer, choice.from);
  if (sellerProblem) return sellerProblem;
  const seller = playerAt(state, choice.from);
  const count = sumLots(choice.bought);
  // A purchase taken as an action buys at least 1 container (R-RULE-26).
  if (count === 0) return "a Factory Purchase must buy at least 1 container (R-RULE-26)";
  const lotsProblem = checkLots(
    choice.bought,
    seller.factoryLots,
    FACTORY_LOT_PRICES,
    `player ${seller.id}'s`,
  );
  if (lotsProblem) return lotsProblem;
  const priceProblem = checkPrice(buyer, lotsPrice(choice.bought, FACTORY_LOT_PRICES));
  if (priceProblem) return priceProblem;
  // The harbor storage limit counts reserve tokens, and nothing may be discarded (pg. 9, 13).
  const space = harborSpace(buyer);
  if (count > space) {
    return `your harbor has room for ${Math.max(0, space)} more container(s) (storage limit, reserve tokens included), you are buying ${count}`;
  }
  const expected = addCounts(lotTotals(buyer.harborLots), lotTotals(choice.bought));
  const got = lotTotals(choice.harborLots);
  if (!countsEqual(expected, got)) {
    return `harborLots must hold exactly your harbor containers plus the bought ones (${describeCounts(expected)}), got ${describeCounts(got)}`;
  }
  return null;
}

export function applyFactoryPurchase(
  draft: GameState,
  id: PlayerId,
  choice: FactoryPurchaseChoice,
): GameEventBody[] {
  const buyer = playerAt(draft, id);
  const seller = playerAt(draft, choice.from);
  const price = lotsPrice(choice.bought, FACTORY_LOT_PRICES);
  buyer.cash -= price;
  seller.cash += price;
  removeFromLots(seller.factoryLots, choice.bought);
  buyer.harborLots = choice.harborLots;
  return [
    {
      type: "factoryPurchased",
      buyer: id,
      seller: seller.id,
      bought: choice.bought,
      price,
      harborLots: choice.harborLots,
    },
  ];
}

/** The opponent whose harbor the ship is docked at, or null. */
export function dockedAt(player: PlayerState): PlayerId | null {
  const location = player.ship.location;
  return typeof location === "object" ? location.harbor : null;
}

/**
 * A Harbor Purchase from `sellerId`'s harbor (pg. 10): at least 1 container (R-RULE-26), lot
 * prices paid to the harbor's owner, within the ship's capacity of 5.
 */
export function checkHarborPurchaseFrom(
  state: GameState,
  buyer: PlayerState,
  sellerId: PlayerId,
  bought: HarborLots,
  anchor: boolean,
): string | null {
  const seller = playerAt(state, sellerId);
  const count = sumLots(bought);
  if (count === 0) {
    return anchor
      ? "an anchor Harbor Purchase must buy at least 1 container; omit purchase to buy nothing (R-RULE-26)"
      : "a Harbor Purchase must buy at least 1 container (R-RULE-26)";
  }
  const lotsProblem = checkLots(
    bought,
    seller.harborLots,
    HARBOR_LOT_PRICES,
    `player ${seller.id}'s`,
  );
  if (lotsProblem) return lotsProblem;
  const priceProblem = checkPrice(buyer, lotsPrice(bought, HARBOR_LOT_PRICES));
  if (priceProblem) return priceProblem;
  const space = shipSpace(buyer);
  if (count > space) {
    return `your ship has room for ${space} more container(s) (capacity 5, pg. 10), you are buying ${count}`;
  }
  return null;
}

/** The same stock and space limits apply on arrival and while docked (v9 pg. 10-11). */
export function checkBankLoad(player: PlayerState, load: ColorCounts): string | null {
  if (!countsWithin(load, player.holdingArea)) {
    return `your holding area has ${describeCounts(player.holdingArea)}, you are loading ${describeCounts(load)}`;
  }
  const space = shipSpace(player);
  if (sumCounts(load) > space) {
    return `your ship has room for ${space} more container(s) (capacity 5, pg. 10), you are loading ${sumCounts(load)}`;
  }
  return null;
}

export function applyBankLoad(player: PlayerState, load: ColorCounts): GameEventBody {
  for (const color of COLORS) player.holdingArea[color] -= load[color];
  player.ship.cargo = addCounts(player.ship.cargo, load);
  return { type: "loaded", player: player.id, containers: load };
}

export function checkHarborPurchase(
  state: GameState,
  buyer: PlayerState,
  choice: HarborPurchaseChoice,
): string | null {
  if ("load" in choice) {
    if (buyer.ship.location !== "bank")
      return "your ship must be docked at the Off-Shore Bank to load from your holding area";
    if (sumCounts(choice.load) === 0) return "load at least 1 container from your holding area";
    return checkBankLoad(buyer, choice.load);
  }
  const seller = dockedAt(buyer);
  if (seller === null) {
    return "your ship must be docked at an opponent's harbor to take a Harbor Purchase (pg. 10)";
  }
  return checkHarborPurchaseFrom(state, buyer, seller, choice.bought, false);
}

export function applyHarborPurchase(
  draft: GameState,
  id: PlayerId,
  sellerId: PlayerId,
  bought: HarborLots,
  anchor: boolean,
): GameEventBody[] {
  const buyer = playerAt(draft, id);
  const seller = playerAt(draft, sellerId);
  const price = lotsPrice(bought, HARBOR_LOT_PRICES);
  buyer.cash -= price;
  seller.cash += price;
  removeFromLots(seller.harborLots, bought);
  buyer.ship.cargo = addCounts(buyer.ship.cargo, lotTotals(bought));
  return [{ type: "harborPurchased", buyer: id, seller: sellerId, bought, price, anchor }];
}
