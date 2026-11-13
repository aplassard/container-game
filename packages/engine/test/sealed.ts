// Structural checks that a sealed delivery bid never leaks (R-AUC-7, R-RULE-13, specs/README.md
// obligation 8): shared by the random-game step checks, the spec-mirroring tests and the unit
// tests. Payloads are scanned field by field, not by eye.

import type { GameEvent, PlayerId } from "../src/index.js";

/**
 * Public events allowed while a bidding round is still open, and the only fields of them that
 * may hold a number: ids, the bidder, and a loan count (loan cards are public, R-RULE-13).
 */
const SEALED_ROUND_TYPES: readonly string[] = [
  "decisionResolved",
  "loanTaken",
  "bidPlaced",
  "runoffBidPlaced",
];
const SEALED_ROUND_NUMBERS: readonly string[] = ["decisionId", "player", "count"];

/** Every numeric leaf of `value`, with its path and its own key. */
export function numericLeaves(
  value: unknown,
  path = "event",
  key = "",
): { path: string; key: string; value: number }[] {
  if (typeof value === "number") return [{ path, key, value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => numericLeaves(v, `${path}[${i}]`, key));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => numericLeaves(v, `${path}.${k}`, k));
  }
  return [];
}

/**
 * The problems with `events`, the events of resolving one `deliveryBid` or `runoffBid` decision of
 * `bidder`: before the round's reveal event (if any), every event visible to anyone but the
 * bidder must be one of the sealed-round types carrying no amount; the only private event is the
 * bidder's own `bidEscrowed`. An empty list means nothing leaked.
 */
export function sealedRoundLeaks(events: readonly GameEvent[], bidder: PlayerId): string[] {
  const problems: string[] = [];
  for (const event of events) {
    if (event.type === "bidsRevealed" || event.type === "runoffRevealed") break;
    if (event.visibility.to === "player") {
      if (event.type !== "bidEscrowed" || event.visibility.player !== bidder) {
        problems.push(`private ${event.type} to ${event.visibility.player} during a sealed round`);
      }
      continue;
    }
    if (!SEALED_ROUND_TYPES.includes(event.type)) {
      problems.push(`public ${event.type} during a sealed round`);
      continue;
    }
    for (const leaf of numericLeaves(event)) {
      if (!SEALED_ROUND_NUMBERS.includes(leaf.key)) {
        problems.push(`public ${event.type} carries ${leaf.path} = ${leaf.value}`);
      }
    }
  }
  return problems;
}

/** Problems with private events anywhere: only `bidEscrowed`, only to the bidder it is about. */
export function privateEventProblems(events: readonly GameEvent[]): string[] {
  return events
    .filter((e) => e.visibility.to === "player")
    .filter(
      (e) =>
        e.type !== "bidEscrowed" ||
        e.visibility.to !== "player" ||
        e.visibility.player !== e.player,
    )
    .map((e) => `unexpected private event ${e.type}`);
}
