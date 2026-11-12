import { COLORS } from "./rules.js";
import type { Color, ColorCounts, FactoryLots, HarborLots } from "./types.js";

export function uniformCounts(n: number): ColorCounts {
  return { red: n, yellow: n, green: n, blue: n, white: n };
}

export function emptyCounts(): ColorCounts {
  return uniformCounts(0);
}

export function countsOf(colors: readonly Color[]): ColorCounts {
  const counts = emptyCounts();
  for (const color of colors) counts[color] += 1;
  return counts;
}

export function sumCounts(counts: ColorCounts): number {
  return COLORS.reduce((sum, color) => sum + counts[color], 0);
}

/** Containers of one colour over several lots, or of every colour when `color` is omitted. */
export function sumLots(lots: readonly ColorCounts[], color?: Color): number {
  return lots.reduce((sum, lot) => sum + (color ? lot[color] : sumCounts(lot)), 0);
}

export function emptyFactoryLots(): FactoryLots {
  return [emptyCounts(), emptyCounts(), emptyCounts(), emptyCounts()];
}

export function emptyHarborLots(): HarborLots {
  return [emptyCounts(), emptyCounts(), emptyCounts(), emptyCounts(), emptyCounts()];
}
