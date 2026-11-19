// Structural checks that a sealed delivery bid never leaks (R-AUC-7, R-RULE-13, specs/README.md
// obligation 8): shared by the random-game step checks, the spec-mirroring tests and the unit
// tests. Payloads are scanned field by field, not by eye.
//
// Not even whether a bidder has bid may reach another seat before the round closes (owner
// decision 2026-11-18): a sealed round's resolution may show others nothing but its reveal and
// the loans taken with the bid, which are public at once like every loan (pg. 16, R-RULE-13,
// owner decision 2026-11-18).

import type { GameEvent, PlayerId } from "../src/index.js";

/** The events of a sealed bid or runoff bid, each private to the bidder it is about. */
const SEALED_ROUND_TYPES: readonly string[] = [
  "decisionResolved",
  "bidPlaced",
  "runoffBidPlaced",
  "bidEscrowed",
];

/**
 * Whether `event` is the one public event a sealed bid of `bidder` may emit before its round's
 * reveal: the bidder's own (not forced) loans, at most 2 (pg. 16).
 */
function isBidLoan(event: GameEvent, bidder: PlayerId): boolean {
  return (
    event.type === "loanTaken" &&
    event.visibility.to === "all" &&
    event.player === bidder &&
    !event.forced &&
    Number.isInteger(event.count) &&
    event.count >= 1 &&
    event.count <= 2
  );
}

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
 * `bidder`: every event must be private to the bidder and one of the sealed-round types, apart
 * from at most one public `loanTaken` of the bidder's own loans (public at once, owner decision
 * 2026-11-18); nothing else may reach another seat, not even that the bidder has bid, and no bid
 * closes its round: the round closes at its fixed time, so its close says nothing about who bid
 * last (R-AUC-7, owner decision 2026-11-18). An empty list means nothing leaked.
 */
export function sealedRoundLeaks(events: readonly GameEvent[], bidder: PlayerId): string[] {
  const problems: string[] = [];
  let loans = 0;
  for (const event of events) {
    if (event.type === "bidsRevealed" || event.type === "runoffRevealed") {
      problems.push(`the bid closed its round (${event.type})`);
      break;
    }
    if (isBidLoan(event, bidder) && loans === 0) {
      loans += 1;
    } else if (event.visibility.to === "all") {
      const amounts = numericLeaves(event)
        .filter((leaf) => !["decisionId", "player"].includes(leaf.key))
        .map((leaf) => ` (${leaf.path} = ${leaf.value})`)
        .join("");
      problems.push(`public ${event.type} during a sealed round${amounts}`);
    } else if (event.visibility.player !== bidder) {
      problems.push(`private ${event.type} to ${event.visibility.player} during a sealed round`);
    } else if (!SEALED_ROUND_TYPES.includes(event.type)) {
      problems.push(`unexpected ${event.type} during a sealed round`);
    }
  }
  return problems;
}

/**
 * Problems with private events anywhere: only the sealed-round events, each only to the bidder it
 * is about. A `loanTaken` is never private (R-RULE-13).
 */
export function privateEventProblems(events: readonly GameEvent[]): string[] {
  return events
    .filter((e) => e.visibility.to === "player")
    .filter(
      (e) =>
        !SEALED_ROUND_TYPES.includes(e.type) ||
        !("player" in e) ||
        e.visibility.to !== "player" ||
        e.visibility.player !== e.player,
    )
    .map((e) => `unexpected private event ${e.type}`);
}
