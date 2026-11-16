// The delivery auction as a scene over the sea map: the seller's cargo, one envelope per bidder
// (sealed, then flipped open on the reveal; the runoff adds a second amount), the seller's
// decision, and the result — with subsidy coins when the cargo is sold. It lingers a few seconds
// after the settlement so the outcome can be read, and can be tucked away to see the map.

import type { DeliveryBidderView, DeliveryView, GameEvent } from "@container/engine";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import type { SeqEvent } from "../client/api.js";
import { cardValue, sumCounts } from "../game/counts.js";
import { BoxPile } from "./Box.js";
import { useGame } from "./context.js";

type Settled = Extract<GameEvent, { type: "deliverySettled" }>;

const LINGER_MS = 5000;

const PHASE_TEXT: Record<DeliveryView["phase"], string> = {
  bidding: "Sealed bids",
  runoff: "Runoff",
  sellerDecision: "The seller decides",
};

function Envelope({
  b,
  mine,
  ownBid,
  top,
}: {
  b: DeliveryBidderView;
  mine: boolean;
  ownBid: { bid: number | null; runoffBid: number | null } | null;
  top: boolean;
}) {
  const { nameOf, colorOf } = useGame();
  const open = b.bid !== null;
  const style = { "--pc": colorOf(b.player) } as CSSProperties;
  const total = (b.bid ?? 0) + (b.runoffBid ?? 0);
  return (
    <li
      className={`env${open ? " env-open" : b.hasBid || ownBid?.bid != null ? " env-sealed" : ""}${top ? " env-top" : ""}`}
      style={style}
      data-testid={`stage-envelope-${b.player}`}
    >
      <div className="env-card">
        <div className="env-back" aria-hidden="true">
          <span className="env-flap" />
          <span className="env-seal" />
        </div>
        <div className="env-front">
          <span className="env-amount">${b.bid ?? 0}</span>
          {b.inRunoff ? (
            <span className="env-runoff">
              {b.runoffBid !== null ? `+$${b.runoffBid} = $${total}` : "+ runoff"}
            </span>
          ) : null}
        </div>
      </div>
      <span className="env-name">{mine ? "You" : nameOf(b.player)}</span>
      <span className="env-state">
        {open
          ? top
            ? "highest"
            : " "
          : mine && ownBid?.bid != null
            ? `yours: $${ownBid.bid}`
            : b.hasBid
              ? "sealed"
              : "sealed bidding"}
      </span>
    </li>
  );
}

function Coins({ n }: { n: number }) {
  return (
    <span className="stage-coins" aria-hidden="true">
      {Array.from({ length: Math.min(8, Math.max(3, Math.ceil(n / 2))) }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: identical coins
          key={i}
          className="stage-coin"
          style={{ animationDelay: `${i * 0.09}s`, left: `${12 + i * 10}%` }}
        />
      ))}
    </span>
  );
}

export function AuctionStage({ events }: { events: readonly SeqEvent[] }) {
  const { view, me, nameOf } = useGame();
  const live = view.delivery;
  // Keep the last auction on stage briefly after it is settled.
  const last = useRef<DeliveryView | null>(null);
  if (live) last.current = live;
  const settled = useMemo((): (Settled & { seq: number }) | null => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (!e) continue;
      if (e.type === "deliverySettled") return e as Settled & { seq: number };
      if (e.type === "deliveryStarted") return null;
    }
    return null;
  }, [events]);
  const [lingerSeq, setLingerSeq] = useState<number | null>(null);
  const [hidden, setHidden] = useState(false);
  const seenSettled = useRef<number | null>(settled?.seq ?? null);
  useEffect(() => {
    if (!settled || settled.seq === seenSettled.current) return;
    seenSettled.current = settled.seq;
    setLingerSeq(settled.seq);
    const t = setTimeout(() => setLingerSeq(null), LINGER_MS);
    return () => clearTimeout(t);
  }, [settled]);
  useEffect(() => {
    if (live) setHidden(false);
  }, [live]);

  const d = live ?? (lingerSeq !== null ? last.current : null);
  if (!d) return null;
  if (hidden) {
    return (
      <button
        type="button"
        className="stage-pill"
        onClick={() => setHidden(false)}
        data-testid="stage-show"
      >
        Delivery auction · {PHASE_TEXT[d.phase]}
      </button>
    );
  }
  const result = !live && settled ? settled : null;
  const totals = d.bidders.map((b) => (b.bid ?? -1) + (b.runoffBid ?? 0));
  const best = Math.max(...totals);
  const revealed = d.bidders.some((b) => b.bid !== null);
  const worth = cardValue(view.you.scoringCard, d.cargo);
  return (
    <section
      className={`stage${result ? " stage-done" : ""}`}
      aria-label="Delivery auction"
      data-testid="auction-stage"
      data-phase={result ? "settled" : d.phase}
    >
      <header className="stage-head">
        <span className="eyebrow">Delivery auction</span>
        <span className="stage-phase">
          {result ? (result.action === "accept" ? "Sold" : "Bought out") : PHASE_TEXT[d.phase]}
        </span>
        <button
          type="button"
          className="icon-btn stage-hide"
          onClick={() => setHidden(true)}
          aria-label="Tuck the auction away"
          title="See the map"
        >
          –
        </button>
      </header>
      <div className="stage-cargo">
        <span className="stage-seller">
          {d.seller === me ? "Your cargo" : `${nameOf(d.seller)}'s cargo`} · {sumCounts(d.cargo)}
        </span>
        <BoxPile counts={d.cargo} size={22} label="cargo for sale" />
        {d.seller !== me ? (
          <span className="stage-worth">
            on your card{" "}
            {worth.low === worth.high ? `$${worth.low}` : `$${worth.low}–$${worth.high}`}
          </span>
        ) : null}
      </div>
      <ol className="envs">
        {d.bidders.map((b) => (
          <Envelope
            key={b.player}
            b={b}
            mine={b.player === me}
            ownBid={b.player === me ? view.you.delivery : null}
            top={revealed && b.bid !== null && (b.bid ?? 0) + (b.runoffBid ?? 0) === best}
          />
        ))}
      </ol>
      {result ? (
        <p className="stage-result" data-testid="stage-result">
          {result.action === "accept" ? (
            <>
              {result.seller === me ? "You" : nameOf(result.seller)} sold to{" "}
              <strong>{result.winner === me ? "you" : nameOf(result.winner)}</strong> for $
              {result.price} and got a ${result.subsidy} subsidy.
              <Coins n={result.price + result.subsidy} />
            </>
          ) : (
            <>
              {result.seller === me ? "You" : nameOf(result.seller)} paid ${result.price} to keep
              the cargo.
            </>
          )}
        </p>
      ) : d.phase === "bidding" ? (
        <p className="stage-note">Each bidder seals one amount; they open together.</p>
      ) : d.phase === "runoff" ? (
        <p className="stage-note">A tie: the tied bidders seal an amount to add.</p>
      ) : (
        <p className="stage-note">
          {d.seller === me ? "You" : nameOf(d.seller)}{" "}
          {d.seller === me
            ? "accept the best bid or buy the cargo out."
            : "is deciding: sell or buy out."}
        </p>
      )}
    </section>
  );
}
