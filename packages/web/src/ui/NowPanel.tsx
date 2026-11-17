// What the table is waiting for right now, and the delivery auction in progress (who has sealed a
// bid; amounts only once revealed).

import type { DeliveryBidderView } from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { countsText } from "../game/describe.js";
import { BoxPile } from "./Box.js";
import { useGame } from "./context.js";
import { DECISION_DOING } from "./PlayerStatus.js";

/**
 * The envelope text for one bidder. While a sealed round is open the server may withhold whether
 * other seats have bid yet (until the round's deadline or close), so "no tick yet" is shown as a
 * neutral sealed envelope, never as "has not bid".
 */
function envelopeText(
  b: DeliveryBidderView,
  mine: { bid: number | null; runoffBid: number | null } | null,
): string {
  if (b.bid === null) {
    if (mine?.bid != null) return `yours: $${mine.bid}`;
    return b.hasBid ? "sealed ✓" : "no bid seen yet";
  }
  const base = `$${b.bid}`;
  if (b.runoffBid !== null) return `${base} + $${b.runoffBid}`;
  if (!b.inRunoff) return base;
  if (mine?.runoffBid != null) return `${base} + yours $${mine.runoffBid}`;
  return `${base} + sealed${b.hasRunoffBid ? " ✓" : ""}`;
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
          Bids are sealed: amounts show when the {d.phase === "runoff" ? "runoff" : "round"} closes.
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
