// Flat Monte Carlo search. Compare the same handful of concrete moves in each
// sampled world, with identical per-seat random streams across alternatives.
import {
  type Choice,
  END_GAME_LOAN_COST,
  finalScores,
  type GameState,
  type OwnDecision,
  type PlayerView,
  resolve,
  scoreIsland,
  scoreLeftovers,
  scoringCard,
  sumLots,
  viewFor,
} from "@container/engine";
import { greedyPurchase, heuristicChoice, islandGain } from "./bot.js";
import * as build from "./choices.js";
import type { Heuristic } from "./kinds.js";
import { Rng } from "./rng.js";
import { type SearchDecision, sampleState } from "./sample.js";

export const DEFAULT_ROLLOUTS = 8;
export const MAX_ROLLOUTS = 64;
export interface SearchOptions {
  /** Number of sampled worlds per candidate. */
  rollouts?: number;
  /** The launcher can interrupt search to leave time to submit a move. */
  stop?: () => boolean;
}

const POLICIES: readonly Heuristic[] = ["merchant", "trader", "appraiser"];

// Start with a playable fallback. Add distinct actions explicitly so that a
// high-priority heuristic (e.g. Produce) doesn't crowd out an immediate delivery.
function candidates(view: PlayerView, d: SearchDecision, rng: Rng): Choice[] {
  const me = view.players[view.you.player];
  if (!me) throw new Error("missing seat");
  const moves = new Map<string, Choice>();
  const add = (choice: Choice) => moves.set(JSON.stringify(choice), choice);
  const offer = (built: build.Built) => {
    if (built.ok) add(built.choice);
  };
  add(heuristicChoice(view, d, rng, "merchant"));
  switch (d.kind) {
    case "turn": {
      const m = d.moves;
      if (m.actionsLeft === 0) break;
      if (m.sail?.island) offer(build.sailIsland(m));
      if (m.sail?.ocean) offer(build.sailOcean(m));
      if (m.produce?.count && m.produce.loansNeeded === 0) {
        const colors = rng.pick(m.produce.sets);
        for (const lot of [2, 3])
          offer(build.produce(m, me, colors, build.producePlacement(me, colors, lot)));
      }
      if (m.factoryPurchase) {
        const fp = m.factoryPurchase;
        const seller = rng.pick(fp.sellers);
        const { bought, count } = greedyPurchase(seller, 4, m.cash, fp.harborSpace, rng);
        if (count)
          offer(
            build.factoryPurchase(
              m,
              me,
              seller.player,
              bought,
              build.purchasePlacement(me, bought),
            ),
          );
      }
      if (m.sail) {
        for (const seller of m.sail.harbors) {
          const { bought, count } = greedyPurchase(seller, 5, m.cash, m.sail.shipSpace, rng);
          if (count) offer(build.sailHarbor(m, seller.player, bought));
        }
      }
      for (const policy of POLICIES) add(heuristicChoice(view, d, rng, policy));
      if (view.turn.gameEndTriggered) add({ kind: "endTurn" });
      break;
    }
    case "deliveryBid":
    case "runoffBid": {
      const { cash, cargo } = d.moves;
      const gain = islandGain(view.you.scoringCard, me.scoringArea, cargo);
      const paid = d.kind === "runoffBid" ? d.moves.tiedAt : 0;
      for (const bid of [0, 1, ...[0.25, 0.6, 0.85].map((f) => Math.round(f * gain) - paid)]) {
        const amount = Math.max(0, Math.min(cash, bid));
        offer(
          d.kind === "deliveryBid"
            ? build.deliveryBid(d.moves, amount)
            : build.runoffBid(d.moves, amount),
        );
      }
      break;
    }
    case "sellerDecision":
      for (const winner of d.moves.accept.winners) offer(build.sellerAccept(d.moves, winner));
      if (d.moves.buyout) offer(build.sellerBuyout(d.moves));
      break;
  }
  return [...moves.values()];
}

function value(state: GameState, seat: number): number {
  const finished = state.phase === "finished" ? finalScores(state) : null;
  const values = state.players.map((p) => {
    if (finished) return finished.players[p.id]?.total ?? 0;
    const island = scoreIsland(scoringCard(p.scoringCard), p.scoringArea).total;
    // Before the final turn, unsold stock and extra capacity still have trading value.
    const trade =
      1.5 * sumLots(p.factoryLots) +
      sumLots(p.harborLots) +
      4 * (p.factories.length - 1) +
      2 * (p.warehouses - 1);
    return p.cash + island + scoreLeftovers(p).total - p.loans * END_GAME_LOAN_COST + trade;
  });
  const lead = (values[seat] ?? 0) - Math.max(...values.filter((_, id) => id !== seat));
  if (!finished) return lead;
  // Prefer a win, including the engine's factory tie-break, over a larger losing score.
  const share = finished.winners.includes(seat) ? 1 / finished.winners.length : 0;
  return 40 * (share - 1 / values.length) + Math.max(-10, Math.min(10, lead));
}

function rollout(
  root: GameState,
  decision: SearchDecision,
  choice: Choice,
  seat: number,
  policies: Heuristic[],
  seeds: number[],
): number {
  const streams = seeds.map((seed) => new Rng(seed));
  let state = resolve(root, decision.id, choice, "player").state;
  let turns = Number(state.turn.activePlayer !== root.turn.activePlayer);
  // Compare at the same turn boundary even when an auction needs extra steps.
  // A hard step bound also covers free actions and unusually busy bank auctions.
  for (
    let step = 0;
    step < 80 && state.phase !== "finished" && turns < 2 * state.players.length;
    step++
  ) {
    const d = state.openDecisions[0];
    if (!d) throw Error("no open rollout decision");
    const active = state.turn.activePlayer;
    if (d.kind === "roundClose") {
      state = resolve(state, d.id, { kind: "roundClose" }, "timeout").state;
    } else {
      const v = viewFor(state, d.player);
      const own = v.decisions[0];
      const rng = streams[d.player];
      if (!own || !rng) throw Error("missing rollout decision");
      const pick = heuristicChoice(v, own, rng, policies[d.player]);
      state = resolve(state, d.id, pick, "player").state;
    }
    if (state.turn.activePlayer !== active) turns++;
  }
  return value(state, seat);
}

export function monteCarlo(
  view: PlayerView,
  d: OwnDecision,
  rng: Rng,
  options: SearchOptions = {},
): Choice {
  if (d.kind === "bankPlacement" || d.kind === "returnPlacement" || d.kind === "seizure") {
    return heuristicChoice(view, d, rng, "merchant");
  }
  const choices = candidates(view, d, rng);
  const first = choices[0];
  if (!first) throw Error("missing Monte Carlo fallback");
  if (choices.length === 1) return first;
  const n = options.rollouts ?? DEFAULT_ROLLOUTS;
  if (!Number.isInteger(n) || n < 1 || n > MAX_ROLLOUTS) throw RangeError("invalid rollout count");
  const seat = view.you.player;
  const totals = new Map(choices.map((c) => [c, 0]));
  let best = first;
  for (let i = 0; i < n; i++) {
    const root = sampleState(view, d, rng);
    const policies = view.players.map(
      (p): Heuristic => (p.id === seat ? "merchant" : rng.pick(POLICIES)),
    );
    const seeds = view.players.map(() => rng.int(2 ** 32));
    let high = -Infinity;
    let leader = first;
    for (const choice of choices) {
      // Never let an incomplete round bias the result in favour of earlier moves.
      if (options.stop?.()) return best;
      const total = (totals.get(choice) ?? 0) + rollout(root, d, choice, seat, policies, seeds);
      totals.set(choice, total);
      if (total > high) {
        high = total;
        leader = choice;
      }
    }
    best = leader;
  }
  return best;
}
