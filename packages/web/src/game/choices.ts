// Choice builders: the only way the UI turns what the human picked into an engine `Choice`. Each
// builder takes the legal `moves` of the decision (plus the player's public board where a full lot
// arrangement is needed) and either returns a choice that the engine accepts, or a plain-language
// reason why the selection cannot be submitted yet. A property test checks every builder output
// against engine `validate` over random games.

import {
  type BankLotIndex,
  type BankPlacementMoves,
  type CallBankLot,
  type Choice,
  type Color,
  type ColorCounts,
  type DeliveryBidMoves,
  FACTORY_LOT_PRICES,
  type FactoryLots,
  HARBOR_LOT_PRICES,
  type HarborLots,
  type LoanMoves,
  loansNeededFor,
  type OwnDecision,
  type PlayerId,
  type PublicPlayer,
  type ReturnPlacementMoves,
  type RunoffBidMoves,
  type SeizureMoves,
  type SellerMoves,
  type SellerOffer,
  type TileContainers,
  type TurnChoice,
  type TurnMoves,
} from "@container/engine";
import { COLORS, emptyCounts, emptyLots, sumCounts, totals } from "./counts.js";

export type Built<T extends Choice = Choice> =
  | { ok: true; choice: T }
  | { ok: false; reason: string };

function ok<T extends Choice>(choice: T): Built<T> {
  return { ok: true, choice };
}
function no<T extends Choice>(reason: string): Built<T> {
  return { ok: false, reason };
}

/** One container placed in a lot: the unit of every arrangement editor. */
export interface Unit {
  color: Color;
  lot: number;
  /** True for containers this choice adds (produced, bought); they are highlighted. */
  fresh?: boolean;
}

export function unitsOf(lots: readonly ColorCounts[], fresh = false): Unit[] {
  const out: Unit[] = [];
  lots.forEach((lot, i) => {
    for (const color of COLORS) {
      for (let n = 0; n < lot[color]; n++)
        out.push(fresh ? { color, lot: i, fresh } : { color, lot: i });
    }
  });
  return out;
}

export function lotsOf(units: readonly Unit[], count: 4): FactoryLots;
export function lotsOf(units: readonly Unit[], count: 5): HarborLots;
export function lotsOf(units: readonly Unit[], count: number): ColorCounts[];
export function lotsOf(units: readonly Unit[], count: number): ColorCounts[] {
  const lots: ColorCounts[] = Array.from({ length: count }, emptyCounts);
  for (const u of units) {
    const lot = lots[Math.max(0, Math.min(count - 1, u.lot))];
    if (lot) lot[u.color] += 1;
  }
  return lots;
}

export function price(lots: readonly ColorCounts[], prices: readonly number[]): number {
  return lots.reduce((sum, lot, i) => sum + sumCounts(lot) * (prices[i] ?? 0), 0);
}

/** Loans a payment needs, or null if even every available loan does not cover it. */
export function loansToPay(cash: number, cost: number, loans: LoanMoves): number | null {
  const needed = loansNeededFor(cash, cost);
  return needed <= loans.available ? needed : null;
}

function withLoans(n: number): { loans?: number } {
  return n > 0 ? { loans: n } : {};
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function loansText(n: number): string {
  return n === 0 ? "" : ` (takes ${n === 1 ? "a $10 loan" : `${n} loans`})`;
}

// ---- turn: free actions ----

export function endTurn(): Built<TurnChoice> {
  return ok({ kind: "endTurn" });
}

export function takeLoan(moves: TurnMoves, count: number): Built<TurnChoice> {
  if (!moves.takeLoan) return no("You are at the loan limit (2 loans).");
  if (!Number.isInteger(count) || count < 1 || count > moves.takeLoan.max) {
    return no(`You may take 1 to ${moves.takeLoan.max} loans.`);
  }
  return ok({ kind: "takeLoan", count });
}

export function repayLoan(moves: TurnMoves, count: number): Built<TurnChoice> {
  if (!moves.repayLoan) {
    return no(
      moves.loans.outstanding === 0
        ? "You have no loans."
        : "You need $10 in hand to repay a loan.",
    );
  }
  if (!Number.isInteger(count) || count < 1 || count > moves.repayLoan.max) {
    return no(`You may repay 1 to ${moves.repayLoan.max} loans.`);
  }
  return ok({ kind: "repayLoan", count });
}

// ---- turn: build ----

export function buildFactory(moves: TurnMoves, color: Color): Built<TurnChoice> {
  const f = moves.build.factory;
  if (!f) return no(buildFactoryBlocked(moves));
  if (!f.colors.includes(color)) return no(`You cannot build a ${color} factory.`);
  return ok({ kind: "build", building: "factory", color, ...withLoans(f.loansNeeded) });
}

export function buildWarehouse(moves: TurnMoves): Built<TurnChoice> {
  const w = moves.build.warehouse;
  if (!w) return no(buildWarehouseBlocked(moves));
  return ok({ kind: "build", building: "warehouse", ...withLoans(w.loansNeeded) });
}

function noActions(moves: TurnMoves): string | null {
  return moves.actionsLeft === 0 ? "No actions left this turn." : null;
}

export function buildFactoryBlocked(moves: TurnMoves): string {
  return noActions(moves) ?? "No factory you can afford, or none left to build.";
}
export function buildWarehouseBlocked(moves: TurnMoves): string {
  return noActions(moves) ?? "No warehouse you can afford, or none left to build.";
}

// ---- turn: produce ----

/**
 * The arrangement editor's starting point for a Produce: the factory containers where they are,
 * the new ones in the $2 lot (index 1).
 */
export function producePlacement(me: PublicPlayer, colors: readonly Color[], lot = 1): Unit[] {
  return [...unitsOf(me.factoryLots), ...colors.map((color) => ({ color, lot, fresh: true }))];
}

export function produce(
  moves: TurnMoves,
  me: PublicPlayer,
  colors: readonly Color[],
  units: readonly Unit[],
): Built<TurnChoice> {
  const p = moves.produce;
  if (!p)
    return no(
      noActions(moves) ??
        "You cannot produce now (once per turn, needs a factory, room and the $1 wage).",
    );
  const key = [...colors].sort().join(",");
  if (!p.sets.some((s) => [...s].sort().join(",") === key)) {
    return no(`Choose ${plural(p.count, "colour")} to produce.`);
  }
  const expected = totals(me.factoryLots);
  for (const c of colors) expected[c] += 1;
  const lots = lotsOf(units, 4);
  const got = totals(lots);
  if (COLORS.some((c) => got[c] !== expected[c]))
    return no("Place every factory container in a lot.");
  return ok({
    kind: "produce",
    colors: [...colors],
    factoryLots: lots,
    ...withLoans(p.loansNeeded),
  });
}

export function produceBlocked(moves: TurnMoves): string {
  return (
    noActions(moves) ??
    "Produce is once per turn and needs a factory, free storage and $1 for wages."
  );
}

// ---- turn: purchases ----

/** The containers of an offer as selectable units (lot index = the seller's lot). */
export function offerUnits(seller: SellerOffer): (Unit & { price: number })[] {
  const out: (Unit & { price: number })[] = [];
  for (const lot of seller.lots) {
    for (const color of COLORS) {
      for (let n = 0; n < lot.containers[color]; n++)
        out.push({ color, lot: lot.lot, price: lot.price });
    }
  }
  return out;
}

/**
 * Factory Purchase: `bought` by the seller's factory lots; `harbor` is the full new harbor
 * arrangement (the old containers plus the bought ones).
 */
export function factoryPurchase(
  moves: TurnMoves,
  me: PublicPlayer,
  from: PlayerId,
  bought: FactoryLots,
  harbor: readonly Unit[],
): Built<TurnChoice> {
  const fp = moves.factoryPurchase;
  if (!fp) return no(factoryPurchaseBlocked(moves));
  const seller = fp.sellers.find((s) => s.player === from);
  if (!seller) return no("Nothing affordable in that factory.");
  const count = bought.reduce((n, l) => n + sumCounts(l), 0);
  if (count === 0) return no("Pick at least one container.");
  if (count > fp.harborSpace)
    return no(`Your harbor has room for ${plural(fp.harborSpace, "container")}.`);
  for (let i = 0; i < 4; i++) {
    const offered = seller.lots.find((l) => l.lot === i)?.containers ?? emptyCounts();
    const lot = bought[i];
    if (lot && COLORS.some((c) => lot[c] > offered[c]))
      return no("Those containers are not for sale.");
  }
  const cost = price(bought, FACTORY_LOT_PRICES);
  const loans = loansToPay(moves.cash, cost, moves.loans);
  if (loans === null)
    return no(`$${cost} is more than you can raise ($${moves.budget} with loans).`);
  const expected = totals([...me.harborLots, ...bought]);
  const lots = lotsOf(harbor, 5);
  const got = totals(lots);
  if (COLORS.some((c) => got[c] !== expected[c]))
    return no("Place the bought containers in your harbor lots.");
  return ok({ kind: "factoryPurchase", from, bought, harborLots: lots, ...withLoans(loans) });
}

export function factoryPurchaseBlocked(moves: TurnMoves): string {
  return noActions(moves) ?? "No room in your harbor, or nothing affordable in other factories.";
}

/** The starting harbor arrangement for a Factory Purchase: bought containers priced $2 above cost. */
export function purchasePlacement(me: PublicPlayer, bought: FactoryLots): Unit[] {
  const fresh: Unit[] = [];
  bought.forEach((lot, i) => {
    for (const color of COLORS) {
      for (let n = 0; n < lot[color]; n++)
        fresh.push({ color, lot: Math.min(4, i + 1), fresh: true });
    }
  });
  return [...unitsOf(me.harborLots), ...fresh];
}

export function harborPurchase(moves: TurnMoves, bought: HarborLots): Built<TurnChoice> {
  const hp = moves.harborPurchase;
  if (!hp) return no(harborPurchaseBlocked(moves));
  const checked = checkHarborBuy(
    hp.seller,
    bought,
    hp.shipSpace,
    moves.cash,
    moves.loans,
    moves.budget,
  );
  if (typeof checked === "string") return no(checked);
  return ok({ kind: "harborPurchase", bought, ...withLoans(checked) });
}

export function harborPurchaseBlocked(moves: TurnMoves): string {
  return noActions(moves) ?? "Dock at another player's harbor with room on your ship first.";
}

/** Loans needed, or why not. */
function checkHarborBuy(
  seller: SellerOffer,
  bought: HarborLots,
  space: number,
  cash: number,
  loans: LoanMoves,
  budget: number,
): number | string {
  const count = bought.reduce((n, l) => n + sumCounts(l), 0);
  if (count === 0) return "Pick at least one container.";
  if (count > space) return `Your ship has room for ${plural(space, "container")}.`;
  for (let i = 0; i < 5; i++) {
    const offered = seller.lots.find((l) => l.lot === i)?.containers ?? emptyCounts();
    const lot = bought[i];
    if (lot && COLORS.some((c) => lot[c] > offered[c])) return "Those containers are not for sale.";
  }
  const cost = price(bought, HARBOR_LOT_PRICES);
  const n = loansToPay(cash, cost, loans);
  if (n === null) return `$${cost} is more than you can raise ($${budget} with loans).`;
  return n;
}

// ---- turn: sail ----

export type SailTarget = "ocean" | "island" | "bank" | { harbor: PlayerId };

export function sailTargets(moves: TurnMoves): SailTarget[] {
  const s = moves.sail;
  if (!s) return [];
  const out: SailTarget[] = [];
  if (s.ocean) out.push("ocean");
  if (s.island) out.push("island");
  if (s.bank) out.push("bank");
  for (const h of s.harbors) out.push({ harbor: h.player });
  return out;
}

export function sailOcean(moves: TurnMoves): Built<TurnChoice> {
  if (!moves.sail?.ocean) return no("You are already at sea.");
  return ok({ kind: "sail", to: "ocean" });
}

export function sailIsland(moves: TurnMoves): Built<TurnChoice> {
  if (!moves.sail?.island) {
    return no(
      moves.sail?.ocean
        ? "Sail to the open sea first."
        : "You need cargo, and must start from the open sea.",
    );
  }
  return ok({ kind: "sail", to: "island" });
}

export function sailBank(moves: TurnMoves, load: ColorCounts): Built<TurnChoice> {
  const b = moves.sail?.bank;
  if (!b) return no("The Bank is reached from the open sea.");
  const n = sumCounts(load);
  if (n > b.maxLoad) return no(`You can load at most ${plural(b.maxLoad, "container")}.`);
  if (COLORS.some((c) => load[c] > b.holdingArea[c] || load[c] < 0))
    return no("Those are not in your holding area.");
  return ok(n > 0 ? { kind: "sail", to: "bank", load: { ...load } } : { kind: "sail", to: "bank" });
}

export function sailHarbor(
  moves: TurnMoves,
  harbor: PlayerId,
  bought: HarborLots | null,
): Built<TurnChoice> {
  const s = moves.sail;
  const seller = s?.harbors.find((h) => h.player === harbor);
  if (!s || !seller) return no("Harbors are reached from the open sea.");
  if (!bought || bought.every((l) => sumCounts(l) === 0))
    return ok({ kind: "sail", to: { harbor } });
  const checked = checkHarborBuy(
    seller,
    bought,
    s.shipSpace,
    moves.cash,
    moves.loans,
    moves.budget,
  );
  if (typeof checked === "string") return no(checked);
  return ok({ kind: "sail", to: { harbor }, purchase: { bought, ...withLoans(checked) } });
}

export function sailBlocked(moves: TurnMoves): string {
  return noActions(moves) ?? "You cannot sail now.";
}

// ---- turn: reprice ----

export function reprice(
  moves: TurnMoves,
  me: PublicPlayer,
  district: "factory" | "harbor",
  units: readonly Unit[],
): Built<TurnChoice> {
  if (!moves.reprice.includes(district)) return no(noActions(moves) ?? "You cannot reprice now.");
  const before = totals(district === "factory" ? me.factoryLots : me.harborLots);
  const lots = district === "factory" ? lotsOf(units, 4) : lotsOf(units, 5);
  const got = totals(lots);
  if (COLORS.some((c) => got[c] !== before[c]))
    return no("Every container must stay in the district.");
  return ok(
    district === "factory"
      ? { kind: "reprice", district, lots: lotsOf(units, 4) }
      : { kind: "reprice", district, lots: lotsOf(units, 5) },
  );
}

// ---- turn: call the Bank ----

export function callBankCash(moves: TurnMoves, lot: CallBankLot, cash: number): Built<TurnChoice> {
  if (!moves.callBank) return no(noActions(moves) ?? "You cannot call the Bank now.");
  if (lot.lotKind !== "container") return no("That lot takes containers.");
  if (!Number.isInteger(cash) || cash < lot.minBid) return no(`Bid at least $${lot.minBid}.`);
  const loans = loansToPay(moves.cash, cash, moves.loans);
  if (loans === null)
    return no(`$${cash} is more than you can raise ($${moves.budget} with loans).`);
  return ok({ kind: "callBank", lotKind: "container", lot: lot.lot, cash, ...withLoans(loans) });
}

export function emptyTile(): TileContainers {
  return { factory: emptyLots(4), harbor: emptyLots(5) };
}

export function callBankContainers(
  moves: TurnMoves,
  lot: CallBankLot,
  containers: TileContainers,
): Built<TurnChoice> {
  const cb = moves.callBank;
  if (!cb) return no(noActions(moves) ?? "You cannot call the Bank now.");
  if (lot.lotKind !== "cash") return no("That lot takes cash.");
  const n = sumCounts(totals([...containers.factory, ...containers.harbor]));
  if (n < lot.minBid) return no(`Bid at least ${plural(lot.minBid, "container")}.`);
  for (const d of ["factory", "harbor"] as const) {
    const have: readonly ColorCounts[] = cb.biddable[d];
    const want: readonly ColorCounts[] = containers[d];
    for (let i = 0; i < want.length; i++) {
      const w = want[i];
      const h = have[i];
      if (w && COLORS.some((c) => w[c] > (h?.[c] ?? 0)))
        return no("You do not have those containers.");
    }
  }
  return ok({
    kind: "callBank",
    lotKind: "cash",
    lot: lot.lot,
    containers: {
      factory: lotsOf(unitsOf(containers.factory), 4),
      harbor: lotsOf(unitsOf(containers.harbor), 5),
    },
  });
}

export function callBankBlocked(moves: TurnMoves): string {
  return (
    noActions(moves) ??
    "Call Bank is once per turn, not after winning a Bank auction, and needs a lot you can outbid."
  );
}

// ---- delivery auction ----

export function deliveryBid(moves: DeliveryBidMoves, amount: number): Built {
  const loans = sealedLoans(moves.cash, moves.maxAmount, moves.loans, amount);
  if (typeof loans === "string") return no(loans);
  return ok({ kind: "deliveryBid", amount, ...withLoans(loans) });
}

export function runoffBid(moves: RunoffBidMoves, amount: number): Built {
  const loans = sealedLoans(moves.cash, moves.maxAmount, moves.loans, amount);
  if (typeof loans === "string") return no(loans);
  return ok({ kind: "runoffBid", amount, ...withLoans(loans) });
}

function sealedLoans(cash: number, max: number, loans: LoanMoves, amount: number): number | string {
  if (!Number.isInteger(amount) || amount < 0) return "Bid a whole number of dollars.";
  if (amount > max) return `You can bid at most $${max}.`;
  const n = loansToPay(cash, amount, loans);
  return n === null ? `You can bid at most $${max}.` : n;
}

export function sellerAccept(moves: SellerMoves, winner: PlayerId | null): Built {
  if (moves.accept.winnerRequired) {
    if (winner === null || !moves.accept.winners.includes(winner))
      return no("Choose who wins the tie.");
    return ok({ kind: "seller", action: "accept", winner });
  }
  return ok({ kind: "seller", action: "accept" });
}

export function sellerBuyout(moves: SellerMoves): Built {
  if (!moves.buyout) return no(`You cannot raise $${moves.price} even with loans.`);
  return ok({ kind: "seller", action: "buyout", ...withLoans(moves.buyout.loansNeeded) });
}

// ---- out-of-turn Bank decisions ----

export function returnPlacement(
  moves: ReturnPlacementMoves,
  factory: readonly Unit[],
  harbor: readonly Unit[],
): Built {
  const placement = { factory: lotsOf(factory, 4), harbor: lotsOf(harbor, 5) };
  for (const d of ["factory", "harbor"] as const) {
    const want = totals(moves.returned[d]);
    const got = totals(placement[d]);
    if (COLORS.some((c) => want[c] !== got[c]))
      return no(`Every returned container stays in your ${d} district.`);
  }
  return ok({ kind: "returnPlacement", placement });
}

export function bankPlacement(moves: BankPlacementMoves, order: readonly Color[]): Built {
  const want = moves.containers;
  const got = emptyCounts();
  for (const c of order) got[c] += 1;
  if (COLORS.some((c) => want[c] !== got[c])) return no("Order every paid container exactly once.");
  return ok({ kind: "bankPlacement", paymentOrder: [...order] });
}

export function seizure(moves: SeizureMoves, index: number): Built {
  const choice = moves.choices[index];
  if (!choice) return no("Pick one of the options.");
  return ok(choice);
}

export function bankLotOf(
  order: readonly Color[],
  lots: readonly BankLotIndex[],
): { color: Color; lot: BankLotIndex }[] {
  return order.map((color, i) => ({ color, lot: lots[i] ?? 0 }));
}

/**
 * What "auto-pass" submits for one of the viewer's own decisions: the same choices a missed
 * deadline would apply (R-PROTO-8) as far as the moves show them — end the turn, bid nothing,
 * accept the sale (a tie goes to the first finalist listed), leave returned containers where
 * they were, pay the Bank in the listed order, and take the first listed seizure option.
 */
export function defaultFor(decision: OwnDecision): Built {
  switch (decision.kind) {
    case "turn":
      return endTurn();
    case "deliveryBid":
      return deliveryBid(decision.moves, 0);
    case "runoffBid":
      return runoffBid(decision.moves, 0);
    case "sellerDecision": {
      const m = decision.moves;
      return sellerAccept(m, m.accept.winnerRequired ? (m.accept.winners[0] ?? null) : null);
    }
    case "returnPlacement":
      return returnPlacement(
        decision.moves,
        unitsOf(decision.moves.returned.factory, true),
        unitsOf(decision.moves.returned.harbor, true),
      );
    case "bankPlacement":
      return bankPlacement(decision.moves, decision.moves.default.paymentOrder);
    case "seizure":
      return seizure(decision.moves, 0);
  }
}
