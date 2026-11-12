// The one gate for moves this engine version does not offer yet. Each entry names a move that the
// rules allow but that a later part of the engine implements (Bank auctions, delivery);
// validate() rejects it here with a reason saying the move is not available. Delete entries as the
// moves land.

import type { DecisionKind } from "./types.js";

type Raw = Record<string, unknown>;

interface UnavailableMove {
  /** Matches the raw (not yet shape-checked) choice. */
  matches: (choice: Raw) => boolean;
  reason: string;
}

export const UNAVAILABLE_MOVES: readonly UnavailableMove[] = [
  {
    matches: (c) => c.kind === "callBank",
    reason: "Call Bank is not available in this version of the game",
  },
  {
    matches: (c) => c.kind === "sail" && c.to === "island",
    reason:
      "sailing to Container Island (delivery auctions) is not available in this version of the game",
  },
];

/** Decision kinds this engine version never opens. */
const UNAVAILABLE_DECISION_KINDS: readonly DecisionKind[] = [
  "deliveryBid",
  "runoffBid",
  "sellerDecision",
  "returnPlacement",
  "bankPlacement",
];

/** The reason a raw choice is not available yet, or null if the gate lets it through. */
export function unavailableMove(choice: object): string | null {
  const raw = choice as Raw;
  return UNAVAILABLE_MOVES.find((move) => move.matches(raw))?.reason ?? null;
}

export function unavailableDecision(kind: DecisionKind): string | null {
  return UNAVAILABLE_DECISION_KINDS.includes(kind)
    ? `${kind} decisions are not available in this version of the game`
    : null;
}
