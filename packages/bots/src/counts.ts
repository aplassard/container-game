// Small pure helpers over colour counts and lots, for the UI and the demo bots.

import {
  COLORS,
  type Color,
  type ColorCounts,
  emptyCounts,
  FACTORY_LOT_PRICES,
  type FactoryLots,
  HARBOR_LOT_PRICES,
  type HarborLots,
  type ScoringCard,
  sumCounts,
} from "@container/engine";

export { COLORS, emptyCounts, sumCounts };

export function totals(lots: readonly ColorCounts[]): ColorCounts {
  const t = emptyCounts();
  for (const lot of lots) for (const c of COLORS) t[c] += lot[c];
  return t;
}

export function addCounts(a: ColorCounts, b: ColorCounts): ColorCounts {
  const out = emptyCounts();
  for (const c of COLORS) out[c] = a[c] + b[c];
  return out;
}

export function subCounts(a: ColorCounts, b: ColorCounts): ColorCounts {
  const out = emptyCounts();
  for (const c of COLORS) out[c] = a[c] - b[c];
  return out;
}

export function countsOf(colors: readonly Color[]): ColorCounts {
  const out = emptyCounts();
  for (const c of colors) out[c] += 1;
  return out;
}

/** The containers as a flat colour list, in colour order. */
export function unitsOf(counts: ColorCounts): Color[] {
  const out: Color[] = [];
  for (const c of COLORS) for (let i = 0; i < counts[c]; i++) out.push(c);
  return out;
}

export function cloneLots<T extends ColorCounts[]>(lots: T): T {
  return lots.map((l) => ({ ...l })) as T;
}

export function emptyLots(n: 4): FactoryLots;
export function emptyLots(n: 5): HarborLots;
export function emptyLots(n: number): ColorCounts[] {
  return Array.from({ length: n }, emptyCounts);
}

export function lotsPrice(lots: readonly ColorCounts[], prices: readonly number[]): number {
  return lots.reduce((sum, lot, i) => sum + sumCounts(lot) * (prices[i] ?? 0), 0);
}

export const factoryPrices: readonly number[] = FACTORY_LOT_PRICES;
export const harborPrices: readonly number[] = HARBOR_LOT_PRICES;

export function countsEqual(a: ColorCounts, b: ColorCounts): boolean {
  return COLORS.every((c) => a[c] === b[c]);
}

export function lotsEqual(a: readonly ColorCounts[], b: readonly ColorCounts[]): boolean {
  return (
    a.length === b.length &&
    a.every((lot, i) => {
      const other = b[i];
      return other !== undefined && countsEqual(lot, other);
    })
  );
}

/**
 * What containers are worth on a scoring card, ignoring the end-of-game discard: the "10/5"
 * colour counts $5 here and $10 when the island ends with all five colours.
 */
export function cardValue(card: ScoringCard, counts: ColorCounts): { low: number; high: number } {
  let low = 0;
  let high = 0;
  for (const c of COLORS) {
    const n = counts[c];
    if (n === 0) continue;
    const v =
      card.ten === c
        ? [10, 10]
        : card.twoValue === c
          ? [5, 10]
          : card.six === c
            ? [6, 6]
            : card.four === c
              ? [4, 4]
              : [2, 2];
    low += n * (v[0] ?? 0);
    high += n * (v[1] ?? 0);
  }
  return { low, high };
}
