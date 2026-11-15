import type { DecisionKind, PlayerId } from "@container/engine";
import { useGame } from "./context.js";

export const DECISION_DOING: Record<DecisionKind, string> = {
  turn: "taking a turn",
  deliveryBid: "sealing a bid",
  runoffBid: "sealing a runoff bid",
  sellerDecision: "deciding on the sale",
  returnPlacement: "re-placing returned containers",
  bankPlacement: "paying the Bank",
  seizure: "choosing what the Bank seizes",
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

export function PlayerStatus({ player }: { player: PlayerId }) {
  const { view, me, seats, snapshot } = useGame();
  const kinds = pendingKinds(view.waitingFor, snapshot.decisions, player, me);
  const agent = seats.find((s) => s.seat === player)?.kind === "agent";
  if (kinds.length === 0)
    return <div className="status status-idle" data-testid={`status-${player}`} />;
  const kind = kinds[0] as DecisionKind;
  const text =
    player === me ? "Your move" : `${agent ? "Thinking" : "Deciding"}: ${DECISION_DOING[kind]}`;
  return (
    <div
      className={`status status-busy${player === me ? " status-you" : ""}`}
      data-testid={`status-${player}`}
    >
      <span className={agent ? "think-ring" : "pulse-dot"} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
