export const BOT_NAMES = {
  trader: "Trader",
  appraiser: "Appraiser",
  merchant: "Merchant",
  "monte-carlo": "Monte Carlo",
} as const;

export type BotKind = keyof typeof BOT_NAMES;

export type Heuristic = Exclude<BotKind, "monte-carlo">;

export function isBotKind(value: unknown): value is BotKind {
  return typeof value === "string" && Object.hasOwn(BOT_NAMES, value);
}
