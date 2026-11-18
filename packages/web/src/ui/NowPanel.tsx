// What the table is waiting for right now, and the delivery auction in progress (who has sealed a
// bid; amounts only once revealed).

import type { DeliveryBidderView } from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { countsText } from "../game/describe.js";
import { BoxPile } from "./Box.js";
import { useGame } from "./context.js";
import { DECISION_DOING } from "./PlayerStatus.js";
import { RoundClock } from "./RoundClock.js";

/**
 * The envelope text for one bidder. While a sealed round is open, whether another bidder has bid
 * is sealed too (R-AUC-7: its status is null), so it reads "in private" whether it has bid or
 * not. Only your own status is shown.
 */
function envelopeText(
  b: DeliveryBidderView,
  mine: { bid: number | null; runoffBid: number | null } | null,
): string {
  if (b.bid === null) {
    if (mine) return mine.bid != null ? `yours: $${mine.bid}` : "your bid";
    if (b.hasBid === null) return "in private";
    return b.hasBid ? "sealed ✓" : "no bid yet";
  }
  const base = `$${b.bid}`;
  if (b.runoffBid !== null) return `${base} + $${b.runoffBid}`;
  if (!b.inRunoff) return base;
  if (mine)
    return mine.runoffBid != null ? `${base} + yours $${mine.runoffBid}` : `${base} + yours?`;
  return `${base} + ${b.hasRunoffBid === null ? "in private" : b.hasRunoffBid ? "sealed ✓" : "…"}`;
}

export function DeliveryStatus() {
  const { view, me, nameOf, colorOf } = useGame();
  const d = view.delivery;
  if (!d) return null;
  const own = view.you.delivery;
  const sealedRound =
    (d.phase === "bidding" && d.bidders.some((b) => b.bid === null)) ||
    (d.phase === "runoff" && d.bidders.some((b) => b.inRunoff && b.runoffBid === null));
  return (
    <div className="delivery-status" data-testid="delivery-status">
      <div className="delivery-head">
        <span className="eyebrow">Delivery auction</span>
        <span>
          {d.seller === me ? "You sell" : `${nameOf(d.seller)} sells`} {countsText(d.cargo)}
        </span>
      </div>
      <BoxPile counts={d.cargo} size={13} label="cargo for sale" />
      <ul className="bidders">
        {d.bidders.map((b) => {
          const style = { "--pc": colorOf(b.player) } as CSSProperties;
          const sealed = b.bid === null || (b.inRunoff && b.runoffBid === null);
          return (
            <li key={b.player} className="bidder" style={style}>
              <span className="bidder-name">{nameOf(b.player)}</span>
              <span
                className={`envelope${sealed ? " envelope-sealed" : " envelope-open"}`}
                data-testid={`envelope-${b.player}`}
              >
                {envelopeText(b, b.player === me ? own : null)}
              </span>
            </li>
          );
        })}
      </ul>
      {sealedRound ? (
        <p className="sealed-note" data-testid="sealed-note">
          Bids are sealed, and so is who has bid: all show when the{" "}
          {d.phase === "runoff" ? "runoff" : "round"} closes, at its fixed time
          {d.closesAt ? (
            <>
              {" "}
              (<RoundClock closesAt={d.closesAt} testId="sealed-note-clock" />)
            </>
          ) : null}
          .
        </p>
      ) : null}
    </div>
  );
}

export function NowPanel({ children }: { children?: ReactNode }) {
  const { view, nameOf, snapshot } = useGame();
  const mine = snapshot.decisions;
  const others = view.waitingFor;
  return (
    <section className="panel now-panel" aria-label="What happens now" data-testid="now-panel">
      {view.phase === "finished" ? (
        <p className="now-line">The game is over.</p>
      ) : mine.length > 0 ? (
        <p className="now-line now-you">
          Your move: {mine.map((d) => DECISION_DOING[d.kind]).join(", ")}
        </p>
      ) : others.length > 0 ? (
        <p className="now-line">
          Waiting for{" "}
          {others.map((d) => `${nameOf(d.player)} (${DECISION_DOING[d.kind]})`).join(", ")}
        </p>
      ) : (
        <p className="now-line">…</p>
      )}
      <DeliveryStatus />
      {children}
    </section>
  );
}
