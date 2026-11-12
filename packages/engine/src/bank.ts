// Paying the Off-Shore Bank (pg. 14): every payment, of cash or of containers, is distributed one
// unit at a time starting at lot I, going I -> II -> III and wrapping, and skipping every lot of
// the kind being paid that holds an auction token (pg. 14 a-c, pg. 15 "no new cash or containers
// can be added to it, for any reason"; R-BANK-1). Each payment starts again at lot I (R-RULE-8g).
// One function serves every payment: interest and seizures now, buyouts and Bank-auction payments
// later.

import type { BankLotIndex, Color, ContainerPlacement, OffShoreBank, Triple } from "./types.js";

/** Lots I, II, III in payment order. */
const BANK_LOTS: readonly BankLotIndex[] = [0, 1, 2];

/** Which Bank lots a payment goes into: cash into the cash lots, containers into the container lots. */
export type BankLotKind = "cash" | "container";

/**
 * The lot each of `units` units of one payment goes to, in order. A lot holds an auction token
 * exactly when an active auction is on it (`bank.auctions`). With at most one active auction per lot
 * kind (pg. 14, R-BANK-3) at least 2 lots of each kind are always open; the assertion guards that.
 */
export function paymentLots(bank: OffShoreBank, kind: BankLotKind, units: number): BankLotIndex[] {
  const tokenLots = new Set(bank.auctions.filter((a) => a.lotKind === kind).map((a) => a.lot));
  const open = BANK_LOTS.filter((lot) => !tokenLots.has(lot));
  if (open.length === 0) {
    throw new Error(`every Bank ${kind} lot holds an auction token: a payment has nowhere to go`);
  }
  return Array.from({ length: units }, (_, i) => open[i % open.length] as BankLotIndex);
}

/** Pays `amount` dollars into the Bank cash lots (the caller takes it from the payer). Returns the dollars per lot. */
export function payCashToBank(bank: OffShoreBank, amount: number): Triple<number> {
  const perLot: Triple<number> = [0, 0, 0];
  for (const lot of paymentLots(bank, "cash", amount)) perLot[lot] += 1;
  for (const lot of [0, 1, 2] as const) bank.cashLots[lot] += perLot[lot];
  return perLot;
}

/**
 * Pays containers into the Bank container lots in `paymentOrder` (the first colour goes to the
 * first open lot from lot I, and so on). The caller removes them from where they came from.
 */
export function payContainersToBank(
  bank: OffShoreBank,
  paymentOrder: readonly Color[],
): ContainerPlacement[] {
  const lots = paymentLots(bank, "container", paymentOrder.length);
  return paymentOrder.map((color, i) => {
    const lot = lots[i] as BankLotIndex;
    bank.containerLots[lot][color] += 1;
    return { color, lot };
  });
}
