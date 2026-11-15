// Samples what the UI's choice builders can construct for one open decision: every option the
// controls offer, with random selections where they offer free picks (which containers, which
// lots, how much). Used by the property test to check each built choice against engine
// `validate`.

import type { Color, ColorCounts, OwnDecision, PlayerView, TurnMoves } from "@container/engine";
import * as B from "../src/game/choices.js";
import { COLORS, emptyCounts, emptyLots, sumCounts } from "../src/game/counts.js";
import type { Rng } from "../src/local/rng.js";

function randomUnits(units: readonly B.Unit[], lots: number, rng: Rng): B.Unit[] {
  return units.map((u) => ({ ...u, lot: rng.int(lots) }));
}

/** A random subset of an offer's containers, as lots; sometimes over the limits on purpose. */
function randomPick(offer: ReturnType<typeof B.offerUnits>, lots: 4 | 5, rng: Rng): ColorCounts[] {
  const bought = lots === 4 ? emptyLots(4) : emptyLots(5);
  for (const u of offer) {
    if (rng.chance(40)) {
      const lot = bought[u.lot];
      if (lot) lot[u.color] += 1;
    }
  }
  return bought;
}

function randomSubset(counts: ColorCounts, rng: Rng): ColorCounts {
  const out = emptyCounts();
  for (const c of COLORS) out[c] = rng.int(counts[c] + 1);
  return out;
}

function turnSamples(view: PlayerView, m: TurnMoves, rng: Rng): B.Built[] {
  const me = view.players[view.you.player];
  if (!me) return [];
  const out: B.Built[] = [B.endTurn()];
  if (m.takeLoan) for (let n = 1; n <= m.takeLoan.max; n++) out.push(B.takeLoan(m, n));
  if (m.repayLoan) for (let n = 1; n <= m.repayLoan.max; n++) out.push(B.repayLoan(m, n));
  for (const color of COLORS) out.push(B.buildFactory(m, color));
  out.push(B.buildWarehouse(m));
  if (m.produce) {
    for (const set of m.produce.sets) {
      out.push(B.produce(m, me, set, B.producePlacement(me, set)));
      out.push(B.produce(m, me, set, randomUnits(B.producePlacement(me, set), 4, rng)));
    }
  }
  if (m.factoryPurchase) {
    for (const seller of m.factoryPurchase.sellers) {
      for (let k = 0; k < 3; k++) {
        const bought = randomPick(B.offerUnits(seller), 4, rng) as never;
        const units = B.purchasePlacement(me, bought);
        out.push(
          B.factoryPurchase(
            m,
            me,
            seller.player,
            bought,
            rng.chance(50) ? units : randomUnits(units, 5, rng),
          ),
        );
      }
    }
  }
  if (m.harborPurchase) {
    for (let k = 0; k < 3; k++) {
      out.push(
        B.harborPurchase(m, randomPick(B.offerUnits(m.harborPurchase.seller), 5, rng) as never),
      );
    }
  }
  if (m.sail) {
    out.push(B.sailOcean(m), B.sailIsland(m));
    if (m.sail.bank) {
      out.push(
        B.sailBank(m, emptyCounts()),
        B.sailBank(m, randomSubset(m.sail.bank.holdingArea, rng)),
      );
    }
    for (const h of m.sail.harbors) {
      out.push(B.sailHarbor(m, h.player, null));
      out.push(B.sailHarbor(m, h.player, randomPick(B.offerUnits(h), 5, rng) as never));
    }
  }
  for (const district of m.reprice) {
    const units = B.unitsOf(district === "factory" ? me.factoryLots : me.harborLots);
    out.push(B.reprice(m, me, district, randomUnits(units, district === "factory" ? 4 : 5, rng)));
  }
  if (m.callBank) {
    for (const lot of m.callBank.lots) {
      if (lot.lotKind === "container") {
        out.push(B.callBankCash(m, lot, lot.minBid));
        out.push(
          B.callBankCash(m, lot, lot.minBid + rng.int(Math.max(1, m.budget - lot.minBid + 2))),
        );
      } else {
        const tile = B.emptyTile();
        const all = [
          ...B.unitsOf(m.callBank.biddable.factory).map((u) => ({ ...u, d: "factory" as const })),
          ...B.unitsOf(m.callBank.biddable.harbor).map((u) => ({ ...u, d: "harbor" as const })),
        ];
        for (const u of all) {
          if (rng.chance(50)) {
            const target = tile[u.d][u.lot];
            if (target) target[u.color] += 1;
          }
        }
        out.push(B.callBankContainers(m, lot, tile));
      }
    }
  }
  return out;
}

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

export function sampleChoices(view: PlayerView, d: OwnDecision, rng: Rng): B.Built[] {
  switch (d.kind) {
    case "turn":
      return turnSamples(view, d.moves, rng);
    case "deliveryBid":
    case "runoffBid": {
      const build = d.kind === "deliveryBid" ? B.deliveryBid : B.runoffBid;
      const m = d.moves;
      return [0, m.cash, m.maxAmount, rng.int(m.maxAmount + 1), m.maxAmount + 1, -1].map((a) =>
        build(m as never, a),
      );
    }
    case "sellerDecision": {
      const m = d.moves;
      return [
        B.sellerAccept(m, null),
        ...m.accept.winners.map((w) => B.sellerAccept(m, w)),
        B.sellerBuyout(m),
      ];
    }
    case "returnPlacement": {
      const m = d.moves;
      const f = B.unitsOf(m.returned.factory);
      const h = B.unitsOf(m.returned.harbor);
      return [
        B.returnPlacement(m, f, h),
        B.returnPlacement(m, randomUnits(f, 4, rng), randomUnits(h, 5, rng)),
      ];
    }
    case "bankPlacement": {
      const m = d.moves;
      const order: Color[] = [];
      for (const c of COLORS) for (let i = 0; i < m.containers[c]; i++) order.push(c);
      return [B.bankPlacement(m, order), B.bankPlacement(m, shuffled(order, rng))];
    }
    case "seizure":
      return d.moves.choices.map((_, i) => B.seizure(d.moves, i));
  }
}

export function countOk(built: readonly B.Built[]): number {
  return built.filter((b) => b.ok).length;
}

export { sumCounts };
