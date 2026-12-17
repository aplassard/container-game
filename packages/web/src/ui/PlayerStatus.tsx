import type { DecisionKind, PlayerId } from "@container/engine";
import { useEffect, useState } from "react";
import type { WaitingDecision } from "../client/api.js";
import { useGame } from "./context.js";

export const DECISION_DOING: Record<DecisionKind, string> = {
  turn: "taking a turn",
  deliveryBid: "sealing a bid",
  runoffBid: "sealing a runoff bid",
  sellerDecision: "deciding on the sale",
  returnPlacement: "re-placing returned containers",
  bankPlacement: "paying the Bank",
  seizure: "choosing what the Bank seizes",
  // Never shown: a sealed round's close is no one's to decide (it is in no view's lists).
  roundClose: "closing the sealed round",
};

/** The decisions a player owes right now, from the public `waitingFor` and our own decisions. */
export function pendingKinds(
  waitingFor: readonly { kind: DecisionKind; player: PlayerId }[],
  own: readonly { kind: DecisionKind }[],
  player: PlayerId,
  me: PlayerId,
): DecisionKind[] {
  if (player === me) return own.map((d) => d.kind);
  return waitingFor.filter((d) => d.player === player).map((d) => d.kind);
}

/** When we first saw each deadline, so the ring can show the share of the time that is left. */
const firstSeen = new Map<string, number>();

export function useNow(active: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return now;
}

/** A countdown ring for an agent's decision deadline (only drawn when the server sent one). */
export function DeadlineRing({ id, deadline }: { id: string; deadline: string }) {
  const end = Date.parse(deadline);
  const now = useNow(Number.isFinite(end));
  if (!Number.isFinite(end)) return null;
  const key = `${id}@${deadline}`;
  let seen = firstSeen.get(key);
  if (seen === undefined) {
    seen = Math.min(now, end);
    firstSeen.set(key, seen);
    if (firstSeen.size > 200) firstSeen.delete(firstSeen.keys().next().value ?? key);
  }
  const total = Math.max(1, end - seen);
  const left = Math.max(0, end - now);
  const share = Math.min(1, left / total);
  const r = 6;
  const c = 2 * Math.PI * r;
  const secs = Math.ceil(left / 1000);
  const label =
    secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : `${secs}s`;
  return (
    <span
      className="deadline"
      data-testid="deadline-ring"
      title="Time left before the move is made for them"
    >
      <svg className="deadline-ring" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="deadline-track" cx="8" cy="8" r={r} />
        <circle
          className="deadline-left"
          cx="8"
          cy="8"
          r={r}
          strokeDasharray={`${(c * share).toFixed(2)} ${c.toFixed(2)}`}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span className="deadline-text">{label}</span>
    </span>
  );
}

export function PlayerStatus({ player }: { player: PlayerId }) {
  const { view, me, seats, snapshot } = useGame();
  const kinds = pendingKinds(view.waitingFor, snapshot.decisions, player, me);
  const agent = seats.find((s) => s.seat === player)?.kind === "agent";
  if (kinds.length === 0)
    return <div className="status status-idle" data-testid={`status-${player}`} />;
  const kind = kinds[0] as DecisionKind;
  const served: readonly WaitingDecision[] = view.waitingFor;
  const waiting = player === me ? undefined : served.find((w) => w.player === player);
  const deadline = waiting?.deadline ?? null;
  const text =
    player === me ? "Your move" : `${agent ? "Thinking" : "Deciding"}: ${DECISION_DOING[kind]}`;
  return (
    <div
      className={`status status-busy${player === me ? " status-you" : ""}`}
      title={text}
      data-testid={`status-${player}`}
    >
      {waiting && deadline ? (
        <DeadlineRing id={String(waiting.id)} deadline={deadline} />
      ) : (
        <span className="pulse-dot" aria-hidden="true" />
      )}
      <span>{text}</span>
    </div>
  );
}
