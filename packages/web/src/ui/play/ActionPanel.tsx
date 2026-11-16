// The primary action panel: what the human can do now. On their turn, every action with only the
// legal ones enabled and a reason under each disabled one; out of turn, the decision they owe
// (opened automatically). Also hosts the composer dialog.

import type { PublicPlayer, TurnMoves } from "@container/engine";
import { type ReactNode, useEffect, useRef } from "react";
import type { OpenDecision } from "../../client/api.js";
import * as B from "../../game/choices.js";
import { poss } from "../../game/describe.js";
import { useGame } from "../context.js";
import { DECISION_DOING } from "../PlayerStatus.js";
import { type Composer, usePlay } from "./context.js";
import { DecisionComposer } from "./out.js";
import { TurnComposer } from "./turn.js";

interface ActionDef {
  key: string;
  label: string;
  detail: string;
  composer: Composer | null;
  /** Null when enabled. */
  blocked: string | null;
  testId: string;
}

function actionsFor(m: TurnMoves, me: PublicPlayer, nameOf: (p: number) => string): ActionDef[] {
  const f = m.build.factory;
  const w = m.build.warehouse;
  const cheapest = [f?.cost, w?.cost].filter((x): x is number => x !== undefined);
  const hp = m.harborPurchase;
  const docked = typeof me.ship.location === "object" ? me.ship.location.harbor : null;
  return [
    {
      key: "build",
      label: "Build",
      detail: cheapest.length ? `from $${Math.min(...cheapest)}` : "factory or warehouse",
      composer: { kind: "build" },
      blocked:
        f || w
          ? null
          : m.actionsLeft === 0
            ? "No actions left."
            : "Nothing you can afford or build.",
      testId: "action-build",
    },
    {
      key: "produce",
      label: "Produce",
      detail: m.produce
        ? `$${m.produce.wage} wage · ${B.plural(m.produce.count, "container")}`
        : "once per turn",
      composer: { kind: "produce" },
      blocked: m.produce ? null : B.produceBlocked(m),
      testId: "action-produce",
    },
    {
      key: "factoryPurchase",
      label: "Buy from a factory",
      detail: m.factoryPurchase ? `room for ${m.factoryPurchase.harborSpace}` : "to your harbor",
      composer: { kind: "factoryPurchase" },
      blocked: m.factoryPurchase ? null : B.factoryPurchaseBlocked(m),
      testId: "action-factory-purchase",
    },
    {
      key: "harborPurchase",
      label: docked !== null ? `Buy from ${poss(nameOf(docked))} harbor` : "Buy from a harbor",
      detail: hp ? `room for ${hp.shipSpace}` : "onto your ship",
      composer: { kind: "harborPurchase" },
      blocked: hp ? null : B.harborPurchaseBlocked(m),
      testId: "action-harbor-purchase",
    },
    {
      key: "sail",
      label: "Sail",
      detail: me.ship.location === "ocean" ? "harbor, Bank or island" : "to the open sea",
      composer: { kind: "sail" },
      blocked: m.sail ? null : B.sailBlocked(m),
      testId: "action-sail",
    },
    {
      key: "reprice",
      label: "Reprice",
      detail: "move price lots",
      composer: { kind: "reprice" },
      blocked: m.reprice.length > 0 ? null : m.actionsLeft === 0 ? "No actions left." : "Not now.",
      testId: "action-reprice",
    },
    {
      key: "callBank",
      label: "Call the Bank",
      detail: "auction a Bank lot",
      composer: { kind: "callBank" },
      blocked: m.callBank ? null : B.callBankBlocked(m),
      testId: "action-call-bank",
    },
  ];
}

function ActionButton({ a, onOpen }: { a: ActionDef; onOpen: (c: Composer) => void }) {
  return (
    <button
      type="button"
      className="action"
      disabled={a.blocked !== null}
      onClick={() => a.composer && onOpen(a.composer)}
      data-testid={a.testId}
      aria-describedby={`${a.testId}-why`}
    >
      <span className="action-label">{a.label}</span>
      <span className="action-detail" id={`${a.testId}-why`}>
        {a.blocked ?? a.detail}
      </span>
    </button>
  );
}

function TurnActions({ decision }: { decision: Extract<OpenDecision, { kind: "turn" }> }) {
  const { view, me, nameOf } = useGame();
  const { open, send, busy } = usePlay();
  const mine = view.players[me];
  if (!mine) return null;
  const m = decision.moves;
  const actions = actionsFor(m, mine, nameOf);
  return (
    <div className="actions-wrap">
      <div className="actions-head">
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
          {m.takeLoan && m.repayLoan
            ? "Loans: take or repay"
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
