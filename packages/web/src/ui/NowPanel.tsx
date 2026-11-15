// What the table is waiting for right now, and the delivery auction in progress (who has sealed a
// bid; amounts only once revealed).

import type { CSSProperties, ReactNode } from "react";
import { countsText } from "../game/describe.js";
import { BoxPile } from "./Box.js";
import { useGame } from "./context.js";
import { DECISION_DOING } from "./PlayerStatus.js";

export function DeliveryStatus() {
  const { view, nameOf, colorOf } = useGame();
  const d = view.delivery;
  if (!d) return null;
  return (
    <div className="delivery-status" data-testid="delivery-status">
      <div className="delivery-head">
        <span className="eyebrow">Delivery auction</span>
        <span>
          {nameOf(d.seller)} sells {countsText(d.cargo)}
        </span>
      </div>
      <BoxPile counts={d.cargo} size={13} label="cargo for sale" />
      <ul className="bidders">
        {d.bidders.map((b) => {
          const style = { "--pc": colorOf(b.player) } as CSSProperties;
          const amount =
            b.bid === null
              ? b.hasBid
                ? "sealed"
                : "…"
              : `$${b.bid}${b.runoffBid !== null ? ` + $${b.runoffBid}` : b.inRunoff ? (b.hasRunoffBid ? " + sealed" : " + …") : ""}`;
          return (
            <li key={b.player} className="bidder" style={style}>
              <span className="bidder-name">{nameOf(b.player)}</span>
              <span className={`envelope${b.hasBid ? " envelope-sealed" : ""}`}>{amount}</span>
            </li>
          );
        })}
      </ul>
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
