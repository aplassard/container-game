// One possible world for a rollout. All inputs come from the acting seat's view.
// The engine's resolve() copies its input, so all branches can share this root.
import {
  type Decision,
  type GameState,
  type OwnDecision,
  type PlayerView,
  SCORING_CARDS,
  STARTING_CASH,
  totalCash,
} from "@container/engine";
import type { Rng } from "./rng.js";

export type SearchDecision = Extract<
  OwnDecision,
  { kind: "turn" | "deliveryBid" | "runoffBid" | "sellerDecision" }
>;

export function sampleState(view: PlayerView, decision: SearchDecision, rng: Rng): GameState {
  const { you, delivery } = view;
  const cards = SCORING_CARDS.filter((c) => c.id !== you.scoringCard.id);
  const players = view.players.map((p) => {
    if (p.id === you.player) return { ...p, cash: you.cash, scoringCard: you.scoringCard.id };
    const card = rng.pick(cards);
    cards.splice(cards.indexOf(card), 1);
    // Starting cash is known. Widen the estimate as trade proceeds. Public loans
    // are already on the board, and revealed bids are tied up in escrow.
    const spread = Math.min(STARTING_CASH, decision.id);
    const bidder = delivery?.bidders.find((b) => b.player === p.id);
    const escrow = (bidder?.bid ?? 0) + (bidder?.runoffBid ?? 0);
    const cash = Math.max(0, STARTING_CASH + rng.int(spread + 1) - rng.int(spread + 1) - escrow);
    return { ...p, cash, scoringCard: card.id };
  });

  const openDecisions: Decision[] = [{ kind: decision.kind, id: decision.id, player: you.player }];
  // The server lists every other bidder throughout a sealed round. Play all
  // of them afresh. No attempt is made to infer who has already submitted.
  for (const d of view.waitingFor) {
    if (d.kind === "deliveryBid" || d.kind === "runoffBid") {
      openDecisions.push({ kind: d.kind, player: d.player, id: d.id });
    }
  }
  let nextDecisionId = Math.max(...openDecisions.map((d) => d.id)) + 1;
  let auction: GameState["delivery"] = null;
  if (delivery) {
    const closeDecision = delivery.phase === "sellerDecision" ? null : nextDecisionId++;
    if (closeDecision !== null)
      openDecisions.push({ kind: "roundClose", player: delivery.seller, id: closeDecision });
    auction = {
      seller: delivery.seller,
      phase: delivery.phase,
      closeDecision,
      finalists: delivery.finalists,
      runoffBidders: delivery.runoffBidders,
      bidders: delivery.bidders.map((b, i) => {
        // Closed decision ids have no further effect. Give them local ids.
        const pending = openDecisions.find((d) => d.player === b.player);
        return {
          player: b.player,
          bid: b.bid,
          runoffBid: b.runoffBid,
          bidDecision: pending?.kind === "deliveryBid" ? pending.id : i,
          runoffDecision: b.inRunoff ? (pending?.id ?? delivery.bidders.length + i) : null,
          bidLoans: 0,
          runoffLoans: 0,
          escrow: (b.bid ?? 0) + (b.runoffBid ?? 0),
        };
      }),
    };
  }
  const state: GameState = {
    config: { ...view.config, seed: 0 },
    prng: 0,
    phase: view.phase,
    firstPlayer: view.firstPlayer,
    players,
    turn: view.turn,
    bank: view.bank,
    supply: { ...view.supply, cash: 0 },
    liveness: { missedTurns: players.map(() => 0), activeResolved: true },
    delivery: auction,
    openDecisions,
    nextDecisionId,
  };
  state.supply.cash = -totalCash(state);
  return state;
}
