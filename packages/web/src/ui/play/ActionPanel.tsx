// The primary action panel: what the human can do now. On their turn, every action with only the
// legal ones enabled and a reason under each disabled one; out of turn, the decision they owe
// (opened automatically). Also hosts the composer dialog.

import { type PlayerView, type PublicPlayer, sumLots, type TurnMoves } from "@container/engine";
import { type ReactNode, useEffect, useRef } from "react";
import type { OpenDecision } from "../../client/api.js";
import * as B from "../../game/choices.js";
import { useGame } from "../context.js";
import { Icon } from "../Icon.js";
import { DECISION_DOING } from "../PlayerStatus.js";
import { type Composer, usePlay } from "./context.js";
import { DecisionComposer } from "./out.js";
import { TurnComposer } from "./turn.js";

interface ActionDef {
  key: Exclude<Composer["kind"], "loan" | "decision">;
  label: string;
  detail: string;
  /** Null when enabled. */
  blocked: string | null;
  testId: string;
}

function actionsFor(m: TurnMoves, me: PublicPlayer, turn: PlayerView["turn"]): ActionDef[] {
  const f = m.build.factory;
  const w = m.build.warehouse;
  const cheapest = [f?.cost, w?.cost].filter((x): x is number => x !== undefined);
  const hp = m.harborPurchase;
  const atBank = me.ship.location === "bank";
  const loadBlocked =
    !atBank && typeof me.ship.location !== "object"
      ? "Dock first."
      : m.sail?.shipSpace === 0
        ? "Ship full."
        : atBank
          ? "Holding area empty."
          : "No affordable cargo.";
  const harborFull =
    sumLots(me.harborLots) + me.reserveTokens.harbor.reduce((n, r) => n + r, 0) >= me.harborStorage;
  const noActions = m.actionsLeft === 0 ? "No actions left." : null;
  return [
    {
      key: "build",
      label: "Build",
      detail: cheapest.length ? `From $${Math.min(...cheapest)}` : "Factory or warehouse",
      blocked: f || w ? null : (noActions ?? "No affordable buildings."),
      testId: "action-build",
    },
    {
      key: "produce",
      label: "Produce",
      detail: m.produce
        ? `$${m.produce.wage} wage · ${B.plural(m.produce.count, "unit")}`
        : "once per turn",
      blocked: m.produce
        ? null
        : (noActions ??
          (turn.produced
            ? "Already produced."
            : m.budget < 1
              ? "Need $1 wage."
              : "Would end game after Bank call.")),
      testId: "action-produce",
    },
    {
      key: "factoryPurchase",
      label: "Buy at factory",
      detail: m.factoryPurchase ? `Room for ${m.factoryPurchase.harborSpace}` : "To your harbor",
      blocked: m.factoryPurchase
        ? null
        : (noActions ?? (harborFull ? "Harbor full." : "No affordable stock.")),
      testId: "action-factory-purchase",
    },
    {
      key: "harborPurchase",
      label: atBank ? "Load at Bank" : "Buy at harbor",
      detail: m.bankLoad
        ? `Up to ${m.bankLoad.maxLoad} · $0`
        : hp
          ? `Room for ${hp.shipSpace}`
          : "Onto your ship",
      blocked: hp || m.bankLoad ? null : (noActions ?? loadBlocked),
      testId: "action-harbor-purchase",
    },
    {
      key: "sail",
      label: "Sail",
      detail: m.sail?.ocean ? "To the open sea" : B.plural(B.sailTargets(m).length, "destination"),
      blocked: m.sail ? null : B.sailBlocked(m),
      testId: "action-sail",
    },
    {
      key: "reprice",
      label: "Reprice",
      detail: "Move price lots",
      blocked: m.reprice.length > 0 ? null : (noActions ?? "Not now."),
      testId: "action-reprice",
    },
    {
      key: "callBank",
      label: "Call the Bank",
      detail: "Auction a lot",
      blocked: m.callBank
        ? null
        : (noActions ??
          (turn.calledBank
            ? "Already called."
            : turn.wonBankAuction
              ? "Won an auction."
              : "No eligible lots.")),
      testId: "action-call-bank",
    },
  ];
}

function ActionButton({ a, onOpen }: { a: ActionDef; onOpen: (c: Composer) => void }) {
  return (
    <button
      type="button"
      className="action"
      data-action={a.key}
      disabled={a.blocked !== null}
      onClick={() => onOpen({ kind: a.key })}
      data-testid={a.testId}
      aria-describedby={`${a.testId}-why`}
    >
      <Icon name={a.key} />
      <span className="action-label">{a.label}</span>
      <span className="action-detail" id={`${a.testId}-why`}>
        {a.blocked ?? a.detail}
      </span>
    </button>
  );
}

function TurnActions({ decision }: { decision: Extract<OpenDecision, { kind: "turn" }> }) {
  const { view, me } = useGame();
  const { open, send, busy } = usePlay();
  const mine = view.players[me];
  if (!mine) return null;
  const m = decision.moves;
  const actions = actionsFor(m, mine, view.turn);
  return (
    <div className="actions-wrap">
      <div className="actions-head" data-testid="turn-indicator">
        <span className="now-you">Your turn</span>
        <span className="pips" role="img" aria-label={`${m.actionsLeft} of 2 actions left`}>
          <span className={`pip${m.actionsLeft >= 1 ? " pip-on" : ""}`} />
          <span className={`pip${m.actionsLeft >= 2 ? " pip-on" : ""}`} />
        </span>
        <span className="muted">{B.plural(m.actionsLeft, "action")} left</span>
      </div>
      <div className="actions" data-testid="actions">
        {actions.map((a) => (
          <ActionButton key={a.key} a={a} onOpen={open} />
        ))}
      </div>
      <div className="actions-free">
        <button
          type="button"
          className="btn btn-ghost btn-small"
          disabled={!m.takeLoan && !m.repayLoan}
          onClick={() => open({ kind: "loan" })}
          data-testid="action-loan"
          title="Free action"
        >
          <Icon name="loan" />
          {m.takeLoan && m.repayLoan
            ? "Manage loans"
            : m.takeLoan
              ? "Take a loan"
              : m.repayLoan
                ? "Repay a loan"
                : "Loans"}
          <span className="free-tag">free</span>
        </button>
        <button
          type="button"
          className={`btn ${m.actionsLeft === 0 ? "btn-primary" : "btn-ghost"} btn-small`}
          disabled={busy}
          onClick={() => void send(decision.id, { kind: "endTurn" })}
          data-testid="end-turn"
          data-decision={decision.id}
        >
          End turn
          <Icon name="endTurn" />
        </button>
      </div>
    </div>
  );
}

function OwedDecision({ decision }: { decision: OpenDecision }) {
  const { open } = usePlay();
  return (
    <div className="owed">
      <p className="now-line now-you">Your move: {DECISION_DOING[decision.kind]}.</p>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => open({ kind: "decision", id: decision.id })}
        data-testid="open-decision"
      >
        {decision.kind === "deliveryBid" || decision.kind === "runoffBid"
          ? "Place your sealed bid"
          : "Decide"}
      </button>
    </div>
  );
}

/** Opens the composer for each new out-of-turn decision once. */
function useAutoOpen(decisions: readonly OpenDecision[]): void {
  const { open, composer, autoPass } = usePlay();
  const seen = useRef(new Set<number>());
  useEffect(() => {
    for (const d of decisions) {
      if (d.kind === "turn" || seen.current.has(d.id)) continue;
      seen.current.add(d.id);
      // With auto-pass on, the default is sent instead of asking.
      if (!composer && !autoPass) open({ kind: "decision", id: d.id });
      return;
    }
  }, [decisions, open, composer, autoPass]);
}

export function ComposerHost() {
  const { snapshot, view, me } = useGame();
  const { composer, close } = usePlay();
  const decisions = snapshot.decisions;
  useAutoOpen(decisions);
  // A composer whose decision is gone closes itself.
  const turn = decisions.find((d) => d.kind === "turn");
  const target =
    composer?.kind === "decision" ? decisions.find((d) => d.id === composer.id) : undefined;
  const stale = composer !== null && (composer.kind === "decision" ? !target : !turn);
  useEffect(() => {
    if (stale) close();
  }, [stale, close]);
  if (!composer || stale) return null;
  if (composer.kind === "decision") return target ? <DecisionComposer decision={target} /> : null;
  const mine = view.players[me];
  if (turn?.kind !== "turn" || !mine) return null;
  return <TurnComposer composer={composer} moves={turn.moves} me={mine} />;
}

export function ActionPanel({ children }: { children?: ReactNode }) {
  const { snapshot } = useGame();
  const { notice, clearNotice } = usePlay();
  const decisions = snapshot.decisions;
  const turn = decisions.find(
    (d): d is Extract<OpenDecision, { kind: "turn" }> => d.kind === "turn",
  );
  const owed = decisions.filter((d) => d.kind !== "turn");
  if (decisions.length === 0 && !notice) return <>{children}</>;
  return (
    <section className="panel action-panel" aria-label="Your move" data-testid="action-panel">
      {notice ? (
        <div className="notice" role="status" data-testid="notice">
          <span>{notice}</span>
          <button type="button" className="icon-btn" onClick={clearNotice} aria-label="Dismiss">
            ×
          </button>
        </div>
      ) : null}
      {owed.map((d) => (
        <OwedDecision key={d.id} decision={d} />
      ))}
      {turn ? <TurnActions decision={turn} /> : null}
      {decisions.length === 0 ? children : null}
    </section>
  );
}
