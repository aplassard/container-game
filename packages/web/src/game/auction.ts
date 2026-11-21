// The last settled delivery auction, rebuilt from its own events (start, reveals, settlement), so
// the lingering result never mixes one auction's envelopes with another auction's outcome.

import type { DeliveryView, GameEvent } from "@container/engine";

export type Settlement = Extract<GameEvent, { type: "deliverySettled" }>;

export interface SettledAuction {
  /** Seq of the settlement event. */
  seq: number;
  view: DeliveryView;
  result: Settlement;
}

/**
 * The most recent auction that is settled, if the latest auction event is its settlement (an
 * auction started after it, or none at all, gives null). Built only from that auction's events.
 */
export function lastSettledAuction(
  events: readonly (GameEvent & { seq: number })[],
): SettledAuction | null {
  let end = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const t = events[i]?.type;
    if (t === "deliverySettled") {
      end = i;
      break;
    }
    if (t === "deliveryStarted") return null;
  }
  if (end < 0) return null;
  let start = -1;
  for (let i = end - 1; i >= 0; i--) {
    if (events[i]?.type === "deliveryStarted") {
      start = i;
      break;
    }
    if (events[i]?.type === "deliverySettled") break;
  }
  const settledEvent = events[end];
  const startEvent = start >= 0 ? events[start] : undefined;
  if (settledEvent?.type !== "deliverySettled" || startEvent?.type !== "deliveryStarted")
    return null;
  const bid = new Map<number, number>();
  const runoff = new Map<number, number>();
  const inRunoff = new Set<number>();
  for (let i = start + 1; i < end; i++) {
    const e = events[i];
    if (!e) continue;
    if (e.type === "bidsRevealed") for (const b of e.bids) bid.set(b.player, b.amount);
    if (e.type === "runoffStarted") for (const p of e.players) inRunoff.add(p);
    if (e.type === "runoffRevealed") for (const b of e.bids) runoff.set(b.player, b.amount);
  }
  const view: DeliveryView = {
    seller: startEvent.seller,
    phase: "sellerDecision",
    cargo: startEvent.cargo,
    bidders: startEvent.bidders.map((p) => ({
      player: p,
      hasBid: bid.has(p),
      bid: bid.get(p) ?? null,
      inRunoff: inRunoff.has(p),
      hasRunoffBid: runoff.has(p),
      runoffBid: runoff.get(p) ?? null,
    })),
    runoffBidders: [...inRunoff],
    finalists: [],
    closesAt: null,
  };
  return { seq: settledEvent.seq, view, result: settledEvent };
}
