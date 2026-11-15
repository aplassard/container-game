// A simple demo bot. It plays from what a seat may see — its own `PlayerView` and the legal moves
// of its own open decision — exactly like a real agent, never from the GameState. It is not
// clever: it produces, buys cheap, ships cargo to Container Island and bids a share of what the
// cargo is worth on its own scoring card, which is enough for demo games to reach the end.

import type {
  Choice,
  Color,
  ColorCounts,
  DeliveryBidChoice,
  FactoryLots,
  HarborLots,
  LotOffer,
  OwnDecision,
  PlayerView,
  PublicPlayer,
  ScoringCard,
  SellerChoice,
  SellerOffer,
  TurnChoice,
  TurnMoves,
} from "@container/engine";
import { COLORS, emptyLots, sumCounts, totals } from "../game/counts.js";
import type { Rng } from "./rng.js";

/** What the bot thinks a container of each colour is worth to it at the end. */
export function cardValues(card: ScoringCard): Record<Color, number> {
  return {
    [card.ten]: 10,
    [card.twoValue]: 7,
    [card.six]: 6,
    [card.four]: 4,
    [card.two]: 2,
  } as Record<Color, number>;
}

function cargoValue(cargo: ColorCounts, card: ScoringCard): number {
  const values = cardValues(card);
  return COLORS.reduce((sum, c) => sum + cargo[c] * values[c], 0);
}

/**
 * Buys greedily from a seller's lots, cheapest first, within `cash`, at most `room` containers.
 * Returns the bought lots (indexed like the seller's district) and the price.
 */
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 4,
  cash: number,
  room: number,
  rng: Rng,
): { bought: FactoryLots; price: number; count: number };
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 5,
  cash: number,
  room: number,
  rng: Rng,
): { bought: HarborLots; price: number; count: number };
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 4 | 5,
  cash: number,
  room: number,
  rng: Rng,
): { bought: ColorCounts[]; price: number; count: number } {
  const bought: ColorCounts[] = lotCount === 4 ? emptyLots(4) : emptyLots(5);
  let left = cash;
  let space = room;
  let count = 0;
  const lots: LotOffer[] = [...seller.lots].sort((a, b) => a.price - b.price);
  for (const lot of lots) {
    const colors = COLORS.filter((c) => lot.containers[c] > 0);
    for (const c of rng.chance(50) ? colors : [...colors].reverse()) {
      for (let i = 0; i < lot.containers[c]; i++) {
        if (space === 0 || lot.price > left) break;
        const target = bought[lot.lot];
        if (!target) break;
        target[c] += 1;
        left -= lot.price;
        space -= 1;
        count += 1;
      }
    }
  }
  return { bought, price: cash - left, count };
}

function bestSeller(sellers: readonly SellerOffer[], cash: number): SellerOffer | null {
  let best: SellerOffer | null = null;
  let bestCount = 0;
  for (const s of sellers) {
    const n = s.lots
      .filter((l) => l.price <= cash)
      .reduce((k, l) => k + sumCounts(l.containers), 0);
    if (n > bestCount) {
      best = s;
      bestCount = n;
    }
  }
  return best;
}

function turnMove(view: PlayerView, me: PublicPlayer, m: TurnMoves, rng: Rng): TurnChoice {
  const cargo = sumCounts(me.ship.cargo);
  const loc = me.ship.location;
  const card = view.you.scoringCard;
  if (m.actionsLeft === 0) {
    if (m.repayLoan && m.cash >= 25) return { kind: "repayLoan", count: 1 };
    return { kind: "endTurn" };
  }
  if (m.repayLoan && m.cash >= 30) return { kind: "repayLoan", count: 1 };
  if (loc === "island" && m.sail?.ocean) return { kind: "sail", to: "ocean" };
  if (
    m.sail?.island &&
    (cargo >= 3 ||
      view.turn.gameEndTriggered ||
      m.sail.shipSpace === 0 ||
      (cargo > 0 && rng.chance(25)))
  ) {
    return { kind: "sail", to: "island" };
  }
  if (m.harborPurchase && cargo < 5) {
    const { bought, count } = greedyPurchase(
      m.harborPurchase.seller,
      5,
      m.cash - 1,
      m.harborPurchase.shipSpace,
      rng,
    );
    if (count > 0) return { kind: "harborPurchase", bought };
  }
  if (m.produce && m.produce.count > 0 && m.produce.loansNeeded === 0 && rng.chance(85)) {
    const colors = rng.pick(m.produce.sets);
    const factoryLots = me.factoryLots.map((l) => ({ ...l })) as typeof me.factoryLots;
    for (const c of colors) {
      const lot = factoryLots[1 + rng.int(3)];
      if (lot) lot[c] += 1;
    }
    return { kind: "produce", colors, factoryLots };
  }
  if (m.factoryPurchase && rng.chance(75)) {
    const seller = bestSeller(m.factoryPurchase.sellers, m.cash - 2);
    if (seller) {
      const room = Math.min(m.factoryPurchase.harborSpace, 1 + rng.int(3));
      const { bought, count } = greedyPurchase(seller, 4, m.cash - 2, room, rng);
      if (count > 0) {
        const harborLots = me.harborLots.map((l) => ({ ...l })) as typeof me.harborLots;
        bought.forEach((lot, i) => {
          const target = harborLots[Math.min(4, i + 1 + rng.int(2))];
          if (target) for (const c of COLORS) target[c] += lot[c];
        });
        return {
          kind: "factoryPurchase",
          from: seller.player,
          bought,
          harborLots,
        };
      }
    }
  }
  if (loc === "ocean" && m.sail && cargo < 5) {
    if (m.sail.bank && m.sail.bank.maxLoad > 0 && rng.chance(60)) {
      const load = { red: 0, yellow: 0, green: 0, blue: 0, white: 0 };
      let room = m.sail.bank.maxLoad;
      for (const c of COLORS) {
        const n = Math.min(room, m.sail.bank.holdingArea[c]);
        load[c] = n;
        room -= n;
      }
      return { kind: "sail", to: "bank", load };
    }
    const seller = bestSeller(m.sail.harbors, m.cash - 1);
    if (seller) {
      const { bought, count } = greedyPurchase(seller, 5, m.cash - 1, m.sail.shipSpace, rng);
      if (count > 0) {
        return {
          kind: "sail",
          to: { harbor: seller.player },
          purchase: { bought },
        };
      }
    }
  }
  if ((loc === "bank" || typeof loc === "object") && m.sail?.ocean && rng.chance(85)) {
    return { kind: "sail", to: "ocean" };
  }
  const factory = m.build.factory;
  if (
    factory &&
    factory.loansNeeded === 0 &&
    me.factories.length < 3 &&
    m.cash >= factory.cost + 4
  ) {
    return { kind: "build", building: "factory", color: rng.pick(factory.colors) };
  }
  const warehouse = m.build.warehouse;
  if (
    warehouse &&
    warehouse.loansNeeded === 0 &&
    me.warehouses < 4 &&
    m.cash >= warehouse.cost + 4
  ) {
    return { kind: "build", building: "warehouse" };
  }
  if (m.callBank && rng.chance(10)) {
    const lot = m.callBank.lots.find(
      (l) => l.lotKind === "container" && l.minBid <= m.cash - 4 && sumCounts(l.containers) > 0,
    );
    if (lot && lot.lotKind === "container") {
      const value = cargoValue(lot.containers, card);
      if (value / 2 > lot.minBid) {
        return { kind: "callBank", lotKind: "container", lot: lot.lot, cash: lot.minBid };
      }
    }
  }
  // Stale harbor prices: occasionally move everything one lot cheaper.
  const harborTotal = sumCounts(totals(me.harborLots));
  if (harborTotal > 0 && m.reprice.includes("harbor") && rng.chance(8)) {
    const lots = emptyLots(5);
    me.harborLots.forEach((lot, i) => {
      const target = lots[Math.max(0, i - 1)];
      if (target) for (const c of COLORS) target[c] += lot[c];
    });
    return { kind: "reprice", district: "harbor", lots };
  }
  if (m.takeLoan && m.cash < 3 && me.loans === 0 && rng.chance(40)) {
    return { kind: "takeLoan", count: 1 };
  }
  return { kind: "endTurn" };
}

function sealedBid(cash: number, cargo: ColorCounts, card: ScoringCard, rng: Rng): number {
  const value = cargoValue(cargo, card);
  const share = 0.3 + rng.int(35) / 100;
  return Math.max(0, Math.min(cash, Math.round(value * share)));
}

function sellerChoice(
  d: Extract<OwnDecision, { kind: "sellerDecision" }>,
  card: ScoringCard,
): SellerChoice {
  const m = d.moves;
  const value = cargoValue(m.cargo, card);
  if (m.buyout && m.buyout.loansNeeded === 0 && m.price * 2.5 < value) {
    return { kind: "seller", action: "buyout" };
  }
  const winner = m.accept.winners[0];
  if (m.accept.winnerRequired && winner !== undefined) {
    return { kind: "seller", action: "accept", winner };
  }
  return { kind: "seller", action: "accept" };
}

/** The bot's choice for one of its own open decisions. */
export function botChoice(view: PlayerView, decision: OwnDecision, rng: Rng): Choice {
  const me = view.players[view.you.player];
  if (!me) throw new Error("bot has no seat");
  const card = view.you.scoringCard;
  switch (decision.kind) {
    case "turn":
      return turnMove(view, me, decision.moves, rng);
    case "deliveryBid": {
      const m = decision.moves;
      const choice: DeliveryBidChoice = {
        kind: "deliveryBid",
        amount: sealedBid(m.cash, m.cargo, card, rng),
      };
      return choice;
    }
    case "runoffBid": {
      const m = decision.moves;
      return { kind: "runoffBid", amount: Math.min(m.cash, rng.int(4)) };
    }
    case "sellerDecision":
      return sellerChoice(decision, card);
    case "returnPlacement":
      return decision.moves.default;
    case "bankPlacement":
      return decision.moves.default;
    case "seizure":
      return decision.moves.default;
  }
}
