// All three policies play from one seat's redacted view and use the same move builders as the UI.
// Trader is the original browser demo policy. Appraiser changes only delivery auctions.
// Merchant uses Appraiser's auctions and prioritizes expansion and fixed sale prices.

import type {
  Choice,
  Color,
  ColorCounts,
  FactoryLots,
  HarborLots,
  LotOffer,
  OwnDecision,
  PlayerView,
  PublicPlayer,
  ScoringCard,
  SellerOffer,
  TurnMoves,
} from "@container/engine";
import { scoreIsland } from "@container/engine";
import {
  type Built,
  bankPlacement,
  buildFactory,
  buildWarehouse,
  callBankCash,
  callBankContainers,
  deliveryBid,
  emptyTile,
  factoryPurchase,
  harborPurchase,
  loadBank,
  produce,
  producePlacement,
  purchasePlacement,
  repayLoan,
  reprice,
  returnPlacement,
  runoffBid,
  sailBank,
  sailHarbor,
  sailIsland,
  sailOcean,
  seizure,
  sellerAccept,
  sellerBuyout,
  takeLoan,
  unitsOf,
} from "./choices.js";
import { addCounts, COLORS, emptyCounts, emptyLots, sumCounts, totals } from "./counts.js";
import type { Heuristic } from "./kinds.js";
import type { Rng } from "./rng.js";

function pickBankLoad(bank: NonNullable<TurnMoves["bankLoad"]>): ColorCounts {
  const load = emptyCounts();
  let room = bank.maxLoad;
  for (const c of COLORS) {
    const n = Math.min(room, bank.holdingArea[c]);
    load[c] = n;
    room -= n;
  }
  return load;
}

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
 * Returns the bought lots (indexed like the seller's district) and how many.
 */
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 4,
  cash: number,
  room: number,
  rng: Rng,
): { bought: FactoryLots; count: number };
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 5,
  cash: number,
  room: number,
  rng: Rng,
): { bought: HarborLots; count: number };
export function greedyPurchase(
  seller: SellerOffer,
  lotCount: 4 | 5,
  cash: number,
  room: number,
  rng: Rng,
): { bought: ColorCounts[]; count: number } {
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
  return { bought, count };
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

/** The first built choice that is legal, in priority order. */
function firstOk(...options: (() => Built | null)[]): Choice | null {
  for (const make of options) {
    const built = make();
    if (built?.ok) return built.choice;
  }
  return null;
}

function turnMove(
  view: PlayerView,
  me: PublicPlayer,
  m: TurnMoves,
  rng: Rng,
  merchant: boolean,
): Choice {
  const cargo = sumCounts(me.ship.cargo);
  const loc = me.ship.location;
  const card = view.you.scoringCard;
  const end: Choice = { kind: "endTurn" };
  if (m.actionsLeft === 0) {
    return (m.cash >= 25 ? firstOk(() => repayLoan(m, 1)) : null) ?? end;
  }
  if (m.bankLoad) return must(loadBank(m, pickBankLoad(m.bankLoad)));
  if (merchant && !view.turn.gameEndTriggered) {
    const { factory, warehouse } = m.build;
    if (me.factories.length < 2 && factory && m.cash >= factory.cost + 4) {
      return must(buildFactory(m, rng.pick(factory.colors)));
    }
    if (me.warehouses < 2 && warehouse && m.cash >= warehouse.cost + 5) {
      return must(buildWarehouse(m));
    }
  }
  const choice = firstOk(
    () => (m.cash >= 30 ? repayLoan(m, 1) : null),
    () => (loc === "island" ? sailOcean(m) : null),
    () =>
      cargo >= 3 ||
      view.turn.gameEndTriggered ||
      m.sail?.shipSpace === 0 ||
      (cargo > 0 && rng.chance(25))
        ? sailIsland(m)
        : null,
    () => {
      if (!m.harborPurchase || cargo >= 5) return null;
      const hp = m.harborPurchase;
      const { bought, count } = greedyPurchase(hp.seller, 5, m.cash - 1, hp.shipSpace, rng);
      return count > 0 ? harborPurchase(m, bought) : null;
    },
    () => {
      const p = m.produce;
      if (!p || p.count === 0 || p.loansNeeded > 0 || !rng.chance(85)) return null;
      const colors = rng.pick(p.sets);
      const units = producePlacement(me, colors).map((u) =>
        merchant ? { ...u, lot: 2 } : u.fresh ? { ...u, lot: 1 + rng.int(3) } : u,
      );
      return produce(m, me, colors, units);
    },
    () => {
      const fp = m.factoryPurchase;
      if (!fp || !rng.chance(75)) return null;
      const seller = bestSeller(fp.sellers, m.cash - 2);
      if (!seller) return null;
      const room = Math.min(fp.harborSpace, 1 + rng.int(3));
      const { bought, count } = greedyPurchase(seller, 4, m.cash - 2, room, rng);
      if (count === 0) return null;
      const units = purchasePlacement(me, bought).map((u) =>
        merchant ? { ...u, lot: 3 } : u.fresh ? { ...u, lot: Math.min(4, u.lot + rng.int(2)) } : u,
      );
      return factoryPurchase(m, me, seller.player, bought, units);
    },
    () => {
      if (loc !== "ocean" || !m.sail || cargo >= 5) return null;
      const bank = m.sail.bank;
      if (bank && bank.maxLoad > 0 && rng.chance(60)) {
        return sailBank(m, pickBankLoad(bank));
      }
      const seller = bestSeller(m.sail.harbors, m.cash - 1);
      if (!seller) return null;
      const { bought, count } = greedyPurchase(seller, 5, m.cash - 1, m.sail.shipSpace, rng);
      return count > 0 ? sailHarbor(m, seller.player, bought) : null;
    },
    () => ((loc === "bank" || typeof loc === "object") && rng.chance(85) ? sailOcean(m) : null),
    () => {
      const f = m.build.factory;
      if (!f || f.loansNeeded > 0 || me.factories.length >= 3 || m.cash < f.cost + 4) return null;
      return buildFactory(m, rng.pick(f.colors));
    },
    () => {
      const w = m.build.warehouse;
      if (!w || w.loansNeeded > 0 || me.warehouses >= 4 || m.cash < w.cost + 4) return null;
      return buildWarehouse(m);
    },
    () => {
      if (!m.callBank || !rng.chance(10)) return null;
      const lot = m.callBank.lots.find(
        (l) => l.lotKind === "container" && l.minBid <= m.cash - 4 && sumCounts(l.containers) > 0,
      );
      if (lot?.lotKind !== "container") return null;
      return cargoValue(lot.containers, card) / 2 > lot.minBid
        ? callBankCash(m, lot, lot.minBid)
        : null;
    },
    () => {
      // Now and then bid containers on a cash lot that is worth it (shows container bid tiles).
      if (!m.callBank) return null;
      const cb = m.callBank;
      const fits = (l: (typeof cb.lots)[number]) =>
        l.lotKind === "cash" && l.minBid <= cb.biddable.count && l.cash >= l.minBid;
      // Outbidding a container bid is likelier than opening one.
      const contested = cb.lots.find((l) => fits(l) && l.holder !== null && l.holder !== me.id);
      const lot =
        contested && rng.chance(45) ? contested : rng.chance(14) ? cb.lots.find(fits) : null;
      if (lot?.lotKind !== "cash") return null;
      const tile = emptyTile();
      let left = Math.min(cb.biddable.count, lot.minBid + rng.int(2));
      // One container per colour per lot, spreading the bid over colours.
      for (const d of ["factory", "harbor"] as const) {
        cb.biddable[d].forEach((counts, i) => {
          for (const c of COLORS) {
            const slot = tile[d][i];
            if (left > 0 && counts[c] > 0 && slot) {
              slot[c] += 1;
              left -= 1;
            }
          }
        });
      }
      const built = left === 0 ? callBankContainers(m, lot, tile) : null;
      return built?.ok ? built : null;
    },
    () => {
      // Stale harbor prices: occasionally move everything one lot cheaper.
      if (sumCounts(totals(me.harborLots)) === 0 || !rng.chance(8)) return null;
      const units = unitsOf(me.harborLots).map((u) => ({ ...u, lot: Math.max(0, u.lot - 1) }));
      return reprice(m, me, "harbor", units);
    },
    () => (m.cash < 3 && me.loans === 0 && rng.chance(40) ? takeLoan(m, 1) : null),
  );
  return choice ?? end;
}

function sealedAmount(cash: number, cargo: ColorCounts, card: ScoringCard, rng: Rng): number {
  const value = cargoValue(cargo, card);
  const share = 0.3 + rng.int(35) / 100;
  return Math.max(0, Math.min(cash, Math.round(value * share)));
}

function must(built: Built): Choice {
  if (!built.ok) throw new Error(`bot built an illegal choice: ${built.reason}`);
  return built.choice;
}

// Value the whole shipment together, including changes to the discard and all-colours bonus.
export function islandGain(card: ScoringCard, area: ColorCounts, cargo: ColorCounts): number {
  return scoreIsland(card, addCounts(area, cargo)).total - scoreIsland(card, area).total;
}

// Keep $2 for trading. A runoff adds to the money already in escrow.
function appraisedBid(gain: number, cash: number, tiedAt?: number): number {
  const target = Math.round(gain * (tiedAt === undefined ? 0.45 : 0.6));
  return Math.max(0, Math.min(cash - 2, target - (tiedAt ?? 0)));
}

/** The bot's choice for one of its own open decisions. */
export function heuristicChoice(
  view: PlayerView,
  decision: OwnDecision,
  rng: Rng,
  kind: Heuristic = "trader",
): Choice {
  const me = view.players[view.you.player];
  if (!me) throw new Error("bot has no seat");
  const card = view.you.scoringCard;
  switch (decision.kind) {
    case "turn":
      return turnMove(view, me, decision.moves, rng, kind === "merchant");
    case "deliveryBid": {
      const m = decision.moves;
      const amount =
        kind === "trader"
          ? sealedAmount(m.cash, m.cargo, card, rng)
          : appraisedBid(islandGain(card, me.scoringArea, m.cargo), m.cash);
      return must(deliveryBid(m, amount));
    }
    case "runoffBid": {
      const m = decision.moves;
      const amount =
        kind === "trader"
          ? Math.min(m.cash, rng.int(4))
          : appraisedBid(islandGain(card, me.scoringArea, m.cargo), m.cash, m.tiedAt);
      return must(runoffBid(m, amount));
    }
    case "sellerDecision": {
      const m = decision.moves;
      // Accepting pays twice the price, buying out costs the price.
      const keep =
        kind === "trader"
          ? cargoValue(m.cargo, card) > 2.5 * m.price
          : islandGain(card, me.scoringArea, m.cargo) > 3 * m.price;
      if (m.buyout?.loansNeeded === 0 && keep) {
        return must(sellerBuyout(m));
      }
      return must(sellerAccept(m, m.accept.winners[0] ?? null));
    }
    case "returnPlacement": {
      const m = decision.moves;
      return must(returnPlacement(m, unitsOf(m.returned.factory), unitsOf(m.returned.harbor)));
    }
    case "bankPlacement":
      return must(bankPlacement(decision.moves, decision.moves.default.paymentOrder));
    case "seizure":
      return must(seizure(decision.moves, 0));
  }
}
