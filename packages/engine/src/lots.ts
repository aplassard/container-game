// Arithmetic on colour counts and lot arrangements, shared by the actions.

import { emptyCounts, sumCounts } from "./counts.js";
import { COLORS } from "./rules.js";
import type { ColorCounts } from "./types.js";

/** Per-colour totals over a district's lots. */
export function lotTotals(lots: readonly ColorCounts[]): ColorCounts {
  const totals = emptyCounts();
  for (const lot of lots) for (const color of COLORS) totals[color] += lot[color];
  return totals;
}

export function addCounts(a: ColorCounts, b: ColorCounts): ColorCounts {
  const sum = emptyCounts();
  for (const color of COLORS) sum[color] = a[color] + b[color];
  return sum;
}

export function countsEqual(a: ColorCounts, b: ColorCounts): boolean {
  return COLORS.every((color) => a[color] === b[color]);
}

/** True if `part` fits inside `whole` in every colour. */
export function countsWithin(part: ColorCounts, whole: ColorCounts): boolean {
  return COLORS.every((color) => part[color] <= whole[color]);
}

/** True if each lot of `part` fits inside the same lot of `whole`. */
export function lotsWithin(part: readonly ColorCounts[], whole: readonly ColorCounts[]): boolean {
  return part.every((lot, i) => {
    const from = whole[i];
    return from !== undefined && countsWithin(lot, from);
  });
}

/** Subtracts `part` from `whole` lot by lot, in place. */
export function removeFromLots(whole: ColorCounts[], part: readonly ColorCounts[]): void {
  part.forEach((lot, i) => {
    const from = whole[i];
    if (!from) return;
    for (const color of COLORS) from[color] -= lot[color];
  });
}

/** The price of `bought`, where lot i costs `prices[i]` per container. */
export function lotsPrice(bought: readonly ColorCounts[], prices: readonly number[]): number {
  return bought.reduce((total, lot, i) => total + sumCounts(lot) * (prices[i] ?? 0), 0);
}

/** A colour multiset written out, e.g. "2 red, 1 blue"; "nothing" if empty. */
export function describeCounts(counts: ColorCounts): string {
  const parts = COLORS.filter((color) => counts[color] > 0).map((c) => `${counts[c]} ${c}`);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

/** A deep copy of plain JSON data (every engine value is plain JSON). */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
