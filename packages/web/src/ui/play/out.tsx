// Composers for decisions owed outside one's own turn: sealed bids, the seller's decision, and the
// Bank decisions (re-placing outbid containers, ordering a Bank payment, choosing a seizure).

import {
  type BankPlacementMoves,
  type Color,
  type ColorCounts,
  type DeliveryBidMoves,
  FACTORY_LOT_PRICES,
  HARBOR_LOT_PRICES,
  type ReturnPlacementMoves,
  type RunoffBidMoves,
  type SeizureMoves,
  type SellerMoves,
} from "@container/engine";
import { useState } from "react";
import type { OpenDecision } from "../../client/api.js";
import * as B from "../../game/choices.js";
import { cardValue, sumCounts } from "../../game/counts.js";
import { countsText, lotName, poss } from "../../game/describe.js";
import { Box, BoxPile } from "../Box.js";
import { useGame } from "../context.js";
import { RoundClock } from "../RoundClock.js";
import { usePlay } from "./context.js";
import {
  AmountInput,
  ArrangeLots,
  CancelButton,
  Confirm,
  LoanNote,
  Modal,
  Summary,
} from "./widgets.js";

function Later() {
  const { close } = usePlay();
  return <CancelButton onClick={close} label="Look at the board" />;
}

function BidComposer({
  id,
  moves,
  runoff,
}: {
  id: number;
  moves: DeliveryBidMoves | RunoffBidMoves;
  runoff: boolean;
}) {
  const { nameOf, view } = useGame();
  const { close } = usePlay();
  const [amount, setAmount] = useState(0);
  const built = runoff
    ? B.runoffBid(moves as RunoffBidMoves, amount)
    : B.deliveryBid(moves as DeliveryBidMoves, amount);
  const loans = built.ok ? ((built.choice as { loans?: number }).loans ?? 0) : 0;
  const r = runoff ? (moves as RunoffBidMoves) : null;
  return (
    <Modal
      title={runoff ? "Runoff bid" : "Sealed bid"}
      subtitle={
        runoff ? (
          <>
            Tied at ${r?.tiedAt} with{" "}
            {r?.runoffBidders
              .filter((p) => p !== moves.player)
              .map(nameOf)
              .join(", ")}
            . Add a sealed amount on top of your bid. All runoff bids open together when the runoff
            closes.
          </>
        ) : (
          <>
            {nameOf(moves.seller)} is selling {countsText(moves.cargo)}. Every bid opens at the same
            moment, when the round closes at its fixed time, never earlier.
          </>
        )
      }
      onClose={close}
      testId="bid-composer"
      footer={
        <>
          <Later />
          <Confirm
            built={built}
            label={`Seal $${amount}${runoff ? " more" : ""}`}
            decisionId={id}
            testId="seal-bid"
          />
        </>
      }
    >
      <div className="cargo-show">
        <BoxPile counts={moves.cargo} size={20} label="cargo" />
        <CardWorth counts={moves.cargo} />
      </div>
      {r ? (
        <Summary rows={r.bids.map((b) => [nameOf(b.player), `$${b.bid}`] as [string, string])} />
      ) : null}
      <AmountInput
        value={amount}
        min={0}
        max={moves.maxAmount}
        cash={moves.cash}
        onChange={setAmount}
        testId="bid-amount"
      />
      <p className="hint">
        You hold ${moves.cash}. If you win, your bid goes to {poss(nameOf(moves.seller))} hand and
        the cargo to your island; if not, you get it back.
      </p>
      <LoanNote loans={loans} sealed />
      {view.delivery?.closesAt ? (
        <p className="bid-window" data-testid="bid-window">
          <RoundClock closesAt={view.delivery.closesAt} prefix="This round closes in" />
          <span> for everyone. No bid by then counts as $0{runoff ? " added" : ""}.</span>
        </p>
      ) : null}
    </Modal>
  );
}

/** What the cargo would be worth on the viewer's own secret card (before the end discard). */
function CardWorth({ counts }: { counts: ColorCounts }) {
  const { view } = useGame();
  const v = cardValue(view.you.scoringCard, counts);
  return (
    <span className="card-worth" data-testid="card-worth">
      On your card: <strong>{v.low === v.high ? `$${v.low}` : `$${v.low}–$${v.high}`}</strong>
    </span>
  );
}

/** "A", "A and B", "A, B and C". */
function listText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function SellerComposer({ id, moves }: { id: number; moves: SellerMoves }) {
  const { nameOf } = useGame();
  const { close } = usePlay();
  const [winner, setWinner] = useState<number | null>(
    moves.accept.winnerRequired ? null : (moves.finalists[0] ?? null),
  );
  const accept = B.sellerAccept(moves, winner);
  const buyout = B.sellerBuyout(moves);
  const top = listText(moves.finalists.map(nameOf));
  return (
    <Modal
      title="Your delivery: sell or keep?"
      subtitle={`Highest bid: $${moves.price} from ${top}.`}
      onClose={close}
      testId="seller-composer"
      wide
      footer={<Later />}
    >
      <div className="cargo-show">
        <BoxPile counts={moves.cargo} size={20} label="cargo" />
        <CardWorth counts={moves.cargo} />
      </div>
      <Summary
        rows={moves.bids.map(
          (b) =>
            [
              nameOf(b.player),
              b.runoffBid === null ? `$${b.bid}` : `$${b.bid} + $${b.runoffBid} = $${b.total}`,
            ] as [string, string],
        )}
      />
      <div className="seller-options">
        <div className="seller-option">
          <h3>Accept</h3>
          <p>
            You get <strong>${moves.price}</strong> from the winner plus a{" "}
            <strong>${moves.price}</strong> subsidy from the Bank:{" "}
            <strong>${moves.price * 2}</strong>. The containers go to the winner's island.
          </p>
          {moves.accept.winnerRequired ? (
            <fieldset className="choice-row">
              <legend className="sr-only">Winner of the tie</legend>
              {moves.accept.winners.map((w) => (
                <button
                  key={w}
                  type="button"
                  className={`choice-card${winner === w ? " choice-on" : ""}`}
                  aria-pressed={winner === w}
                  data-testid={`winner-${w}`}
                  onClick={() => setWinner(w)}
                >
                  <span className="choice-name">{nameOf(w)}</span>
                </button>
              ))}
            </fieldset>
          ) : null}
          <Confirm
            built={accept}
            label={`Sell for $${moves.price * 2}`}
            decisionId={id}
            testId="seller-accept"
          />
        </div>
        <div className="seller-option">
          <h3>Buy out</h3>
          <p>
            Pay <strong>${moves.price}</strong> to the Bank and keep the containers on your own
            island.
          </p>
          {moves.buyout ? <LoanNote loans={moves.buyout.loansNeeded} /> : null}
          <Confirm
            built={buyout}
            label={`Keep for $${moves.price}`}
            decisionId={id}
            testId="seller-buyout"
            secondary
          />
        </div>
      </div>
    </Modal>
  );
}

function ReturnComposer({ id, moves }: { id: number; moves: ReturnPlacementMoves }) {
  const { close } = usePlay();
  const [factory, setFactory] = useState(() => B.unitsOf(moves.returned.factory, true));
  const [harbor, setHarbor] = useState(() => B.unitsOf(moves.returned.harbor, true));
  const built = B.returnPlacement(moves, factory, harbor);
  return (
    <Modal
      title="You were outbid at the Bank"
      subtitle="Your containers came back. Put them in any price lot of the district they came from."
      onClose={close}
      wide
      footer={
        <>
          <Later />
          <Confirm built={built} label="Place them" decisionId={id} testId="return-confirm" />
        </>
      }
    >
      {factory.length > 0 ? (
        <ArrangeLots
          freshTag="back"
          units={factory}
          prices={FACTORY_LOT_PRICES}
          onChange={setFactory}
          label="Factory"
          testId="return-factory"
        />
      ) : null}
      {harbor.length > 0 ? (
        <ArrangeLots
          freshTag="back"
          units={harbor}
          prices={HARBOR_LOT_PRICES}
          onChange={setHarbor}
          label="Harbor"
          testId="return-harbor"
        />
      ) : null}
    </Modal>
  );
}

function BankPlacementComposer({ id, moves }: { id: number; moves: BankPlacementMoves }) {
  const { close } = usePlay();
  const [order, setOrder] = useState<Color[]>(() => [...moves.default.paymentOrder]);
  const built = B.bankPlacement(moves, order);
  const swap = (i: number, j: number) => {
    const next = [...order];
    const a = next[i];
    const b = next[j];
    if (a === undefined || b === undefined) return;
    next[i] = b;
    next[j] = a;
    setOrder(next);
  };
  return (
    <Modal
      title="Pay the Bank"
      subtitle={`You won the cash lot. Your ${B.plural(sumCounts(moves.containers), "container")} go into the Bank's container lots in the order you choose.`}
      onClose={close}
      footer={
        <>
          <Later />
          <Confirm built={built} label="Pay" decisionId={id} testId="bank-placement-confirm" />
        </>
      }
    >
      <ol className="order-list">
        {B.bankLotOf(order, moves.lots).map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the payment order is positional
          <li key={i} className="order-row">
            <Box color={p.color} size={16} />
            <span className="order-lot">→ lot {lotName(p.lot)}</span>
            <button
              type="button"
              className="step-btn"
              disabled={i === 0}
              onClick={() => swap(i, i - 1)}
              aria-label="Earlier"
            >
              ↑
            </button>
            <button
              type="button"
              className="step-btn"
              disabled={i === order.length - 1}
              onClick={() => swap(i, i + 1)}
              aria-label="Later"
            >
              ↓
            </button>
          </li>
        ))}
      </ol>
    </Modal>
  );
}

const LOCATION_TEXT = {
  scoringArea: "island",
  ship: "ship",
  holdingArea: "holding area",
  harbor: "harbor",
  factory: "factory",
} as const;

function SeizureComposer({ id, moves }: { id: number; moves: SeizureMoves }) {
  const { nameOf } = useGame();
  const { close } = usePlay();
  // Start on what a missed deadline would take.
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      moves.choices.findIndex((c) => JSON.stringify(c) === JSON.stringify(moves.default)),
    ),
  );
  const built = B.seizure(moves, index);
  // Options that take the same containers differ only in which Bank lot each one goes to.
  const groups: { key: string; indices: number[] }[] = [];
  moves.choices.forEach((c, i) => {
    // The same containers taken in another order are the same set: order is step 2.
    const key = c.containers
      .map((it, k) => `${moves.locations[k] ?? ""}:${JSON.stringify(it)}`)
      .sort()
      .join("|");
    const g = groups.find((x) => x.key === key);
    if (g) g.indices.push(i);
    else groups.push({ key, indices: [i] });
  });
  const current = groups.find((g) => g.indices.includes(index));
  // Within the set, choices with the same payment order put each container in the same Bank lot:
  // offer each order once, standing for the selected choice when it is that order.
  const orderKey = (i: number) => (moves.choices[i]?.paymentOrder ?? []).join(",");
  const orders: number[] = [];
  for (const i of current?.indices ?? []) {
    const k = orderKey(i);
    const at = orders.findIndex((o) => orderKey(o) === k);
    if (at < 0) orders.push(i);
    else if (i === index) orders[at] = i;
  }
  return (
    <Modal
      title={`The Bank seizes from ${nameOf(moves.defaulter)}`}
      subtitle={`${nameOf(moves.defaulter)} could not pay interest. You pick what the Bank takes.`}
      onClose={close}
      wide
      footer={
        <>
          <Later />
          <Confirm built={built} label="Seize" decisionId={id} testId="seizure-confirm" />
        </>
      }
    >
      <div className="arrange-label">What the Bank takes</div>
      <div className="choice-grid">
        {groups.map((g) => {
          const c = moves.choices[g.indices[0] ?? 0];
          if (!c) return null;
          const on = g.indices.includes(index);
          return (
            <button
              key={g.key}
              type="button"
              className={`choice-card${on ? " choice-on" : ""}`}
              aria-pressed={on}
              data-testid={`seizure-${g.indices[0]}`}
              aria-label={c.containers
                .map(
                  (it, k) => `${it.color} from ${LOCATION_TEXT[moves.locations[k] ?? "factory"]}`,
                )
                .sort()
                .join(", ")}
              onClick={() => setIndex(g.indices[0] ?? 0)}
            >
              {c.containers.map((it, k) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional
                  key={k}
                  className="seize-item"
                >
                  <Box color={it.color} size={14} />
                  <span className="choice-meta">
                    {LOCATION_TEXT[moves.locations[k] ?? "factory"]}
                    {it.lot !== null && it.lot !== undefined
                      ? ` $${(moves.locations[k] === "harbor" ? HARBOR_LOT_PRICES : FACTORY_LOT_PRICES)[it.lot]}`
                      : ""}
                  </span>
                </span>
              ))}
            </button>
          );
        })}
      </div>
      {orders.length > 1 ? (
        <>
          <div className="arrange-label">The order they go into the Bank's container lots</div>
          <div className="choice-grid">
            {orders.map((i) => {
              const c = moves.choices[i];
              if (!c) return null;
              return (
                <button
                  key={i}
                  type="button"
                  className={`choice-card${i === index ? " choice-on" : ""}`}
                  aria-pressed={i === index}
                  data-testid={`seizure-order-${i}`}
                  onClick={() => setIndex(i)}
                >
                  {c.paymentOrder.map((color, k) => (
                    <span
                      // biome-ignore lint/suspicious/noArrayIndexKey: positional
                      key={k}
                      className="seize-item"
                    >
                      <span className="choice-meta">{k + 1}.</span>
                      <Box color={color} size={14} />
                    </span>
                  ))}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </Modal>
  );
}

export function DecisionComposer({ decision }: { decision: OpenDecision }) {
  const key = String(decision.id);
  switch (decision.kind) {
    case "deliveryBid":
      return <BidComposer key={key} id={decision.id} moves={decision.moves} runoff={false} />;
    case "runoffBid":
      return <BidComposer key={key} id={decision.id} moves={decision.moves} runoff />;
    case "sellerDecision":
      return <SellerComposer key={key} id={decision.id} moves={decision.moves} />;
    case "returnPlacement":
      return <ReturnComposer key={key} id={decision.id} moves={decision.moves} />;
    case "bankPlacement":
      return <BankPlacementComposer key={key} id={decision.id} moves={decision.moves} />;
    case "seizure":
      return <SeizureComposer key={key} id={decision.id} moves={decision.moves} />;
    case "turn":
      return null;
  }
}
