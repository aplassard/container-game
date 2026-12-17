import type { Choice, OwnDecision, PlayerView } from "@container/engine";
import { heuristicChoice } from "./bot.js";
import type { BotKind } from "./kinds.js";
import { monteCarlo, type SearchOptions } from "./monte-carlo.js";
import type { Rng } from "./rng.js";

export { BOT_NAMES, type BotKind, isBotKind } from "./kinds.js";
export { DEFAULT_ROLLOUTS, MAX_ROLLOUTS, type SearchOptions } from "./monte-carlo.js";
export { Rng } from "./rng.js";

export function botChoice(
  view: PlayerView,
  decision: OwnDecision,
  rng: Rng,
  kind: BotKind = "trader",
  options?: SearchOptions,
): Choice {
  return kind === "monte-carlo"
    ? monteCarlo(view, decision, rng, options)
    : heuristicChoice(view, decision, rng, kind);
}
