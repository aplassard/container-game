// The one gate for moves this engine version does not offer yet. Each entry names a move that the
// rules allow but that a later part of the engine implements (loans, Bank auctions, delivery);
// validate() rejects it here with a reason saying the move is not available. Delete entries as the
// moves land.

import type { DecisionKind } from "./types.js";

type Raw = Record<string, unknown>;

interface UnavailableMove {
  /** Matches the raw (not yet shape-checked) choice. */
  matches: (choice: Raw) => boolean;
  reason: string;
}

/** A positive whole `loans` count; malformed counts are left to the shape check. */
function takesLoans(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const loans = (value as Raw).loans;
  return Number.isInteger(loans) && (loans as number) > 0;
}

/** The turn choices that make a payment and so may carry `loans` (see WithLoans). */
const PAYING_KINDS: readonly unknown[] = ["build", "produce", "factoryPurchase", "harborPurchase"];

export const UNAVAILABLE_MOVES: readonly UnavailableMove[] = [
  {
    matches: (c) => c.kind === "callBank",
    reason: "Call Bank is not available in this version of the game",
  },
  {
    matches: (c) => c.kind === "takeLoan",
    reason: "taking a loan is not available in this version of the game",
  },
  {
    matches: (c) => c.kind === "repayLoan",
    reason: "repaying a loan is not available in this version of the game",
  },
  {
    matches: (c) => c.kind === "sail" && c.to === "island",
    reason:
      "sailing to Container Island (delivery auctions) is not available in this version of the game",
  },
  {
    matches: (c) =>
      (PAYING_KINDS.includes(c.kind) && takesLoans(c)) ||
      (c.kind === "sail" && takesLoans(c.purchase)),
    reason: "taking loans with a move is not available in this version of the game; omit loans",
  },
];

/** Decision kinds this engine version never opens. */
const UNAVAILABLE_DECISION_KINDS: readonly DecisionKind[] = [
  "deliveryBid",
  "runoffBid",
  "sellerDecision",
  "returnPlacement",
  "seizure",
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
