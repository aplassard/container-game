// The delivery auction as a scene over the sea map: the seller's cargo, one envelope per bidder
// (sealed, then flipped open on the reveal; the runoff adds a second amount), the seller's
// decision, and the result — with subsidy coins when the cargo is sold. It lingers a few seconds
// after the settlement so the outcome can be read, and can be tucked away to see the map.
//
// While a round is open, whether another bidder has bid is sealed too (R-AUC-7): its envelope is
// "in private", one look whether it has bid or not. Only your own envelope shows your status.
// A round closes at its fixed time, shown to everyone as a countdown, never when its last bid is
// in: the envelopes open only then (owner decision 2026-11-18).

import type { DeliveryBidderView, DeliveryView } from "@container/engine";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import type { SeqEvent } from "../client/api.js";
import { lastSettledAuction } from "../game/auction.js";
import { cardValue, sumCounts } from "../game/counts.js";
import { BoxPile } from "./Box.js";
import { useGame } from "./context.js";
import { RoundClock } from "./RoundClock.js";

const LINGER_MS = 5000;

const PHASE_TEXT: Record<DeliveryView["phase"], string> = {
  bidding: "Sealed bids",
  runoff: "Runoff",
  sellerDecision: "The seller decides",
};

/** How an envelope is drawn: open (revealed), sealed, private (status hidden) or waiting. */
type EnvelopeLook = "open" | "sealed" | "private" | "waiting";

type OwnBid = { bid: number | null; runoffBid: number | null } | null;

/**
 * The look and words of one envelope. Yours shows your own status; another bidder's status is
 * null while its round is open, and then its envelope is "private", never "waiting" or "sealed".
 */
export function envelopeLook(
  b: DeliveryBidderView,
  mine: boolean,
  ownBid: OwnBid,
): { look: EnvelopeLook; label: string; state: string } {
  if (b.bid !== null) {
    const total = b.bid + (b.runoffBid ?? 0);
    return { look: "open", label: `bid $${total}`, state: " " };
  }
  if (mine) {
    return ownBid?.bid != null
      ? { look: "sealed", label: `your sealed bid: $${ownBid.bid}`, state: `yours: $${ownBid.bid}` }
      : { look: "waiting", label: "your bid is not sealed yet", state: "your bid" };
  }
  if (b.hasBid === null) {
    return { look: "private", label: "bidding in private until the reveal", state: "in private" };
  }
  return b.hasBid
    ? { look: "sealed", label: "sealed bid", state: "sealed" }
    : { look: "waiting", label: "no bid yet", state: "no bid yet" };
}

/** The runoff line of an open envelope: the addition once revealed, else whose it is. */
function runoffText(b: DeliveryBidderView, mine: boolean, ownBid: OwnBid): string {
  const total = (b.bid ?? 0) + (b.runoffBid ?? 0);
  if (b.runoffBid !== null) return `+$${b.runoffBid} = $${total}`;
  if (mine) return ownBid?.runoffBid != null ? `+ yours $${ownBid.runoffBid}` : "+ your add";
  return "+ in private";
}

function Envelope({
  b,
  mine,
  ownBid,
  top,
}: {
  b: DeliveryBidderView;
  mine: boolean;
  ownBid: OwnBid;
  top: boolean;
}) {
  const { nameOf, colorOf } = useGame();
  const style = { "--pc": colorOf(b.player) } as CSSProperties;
  const { look, label, state } = envelopeLook(b, mine, ownBid);
  const runoffPrivate = b.inRunoff && b.runoffBid === null && !mine;
  return (
    <li
      aria-label={`${mine ? "You" : nameOf(b.player)}: ${label}`}
      className={`env${look === "waiting" ? "" : ` env-${look}`}${runoffPrivate ? " env-runoff-private" : ""}${top ? " env-top" : ""}`}
      style={style}
      data-testid={`stage-envelope-${b.player}`}
      data-look={look}
    >
      <div className="env-card">
        <div className="env-back" aria-hidden="true">
          <span className="env-flap" />
          <span className="env-seal" />
        </div>
        {look === "private" ? (
          <div className="env-veil" aria-hidden="true">
            <span className="env-veil-mark">?</span>
          </div>
        ) : null}
        <div className="env-front">
          {look === "open" ? <span className="env-amount">${b.bid}</span> : null}
          {b.inRunoff ? <span className="env-runoff">{runoffText(b, mine, ownBid)}</span> : null}
        </div>
      </div>
      <span className="env-name">{mine ? "You" : nameOf(b.player)}</span>
      <span className="env-state">{look === "open" ? (top ? "highest" : " ") : state}</span>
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
  // After an auction is settled it lingers, drawn only from that auction's own events.
  const settled = useMemo(() => lastSettledAuction(events), [events]);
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

  const lingering = !live && settled !== null && lingerSeq === settled.seq ? settled : null;
  const d = live ?? lingering?.view ?? null;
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
  const result = lingering?.result ?? null;
  const totals = d.bidders.map((b) => (b.bid ?? -1) + (b.runoffBid ?? 0));
  const best = Math.max(...totals);
  const revealed = d.bidders.some((b) => b.bid !== null);
  const worth = cardValue(view.you.scoringCard, d.cargo);
  const own = view.you.delivery;
  const myEnvelope = d.bidders.find((b) => b.player === me);
  // Your own amount for the open round is in: it stays sealed until the round's close.
  const sealedMine =
    !result &&
    myEnvelope !== undefined &&
    ((d.phase === "bidding" && own?.bid != null) ||
      (d.phase === "runoff" && myEnvelope.inRunoff && own?.runoffBid != null));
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
        {!result && d.phase !== "sellerDecision" ? (
          <RoundClock closesAt={d.closesAt} testId="stage-closes" />
        ) : null}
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
      ) : sealedMine ? (
        <p className="stage-note" data-testid="stage-sealed-note">
          Your {d.phase === "runoff" ? "runoff " : ""}bid is sealed
          {d.closesAt ? (
            <>
              {" "}
              —{" "}
              <RoundClock
                closesAt={d.closesAt}
                prefix="the round closes in"
                testId="sealed-clock"
              />
            </>
          ) : null}
          . Every envelope opens then, together.
        </p>
      ) : d.phase === "bidding" ? (
        <p className="stage-note">
          Each bidder seals one amount in private; they all open together when the round closes.
        </p>
      ) : d.phase === "runoff" ? (
        <p className="stage-note">
          A tie: the tied bidders seal an amount to add, in private, until the runoff closes.
        </p>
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
