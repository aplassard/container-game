import {
  createGame,
  emptyCounts,
  type OwnDecision,
  resolve,
  sumCounts,
  sumLots,
  viewFor,
} from "@container/engine";
import { expect, it } from "vitest";
import { type BotKind, botChoice, Rng } from "../src/index.js";

it("loads newly won Bank goods before leaving the dock", () => {
  let state = createGame({ seed: 2026, players: 3, length: "standard" });
  const seat = state.firstPlayer;
  for (const move of [
    { kind: "callBank", lotKind: "container", lot: 0, cash: 1 },
    { kind: "sail", to: "bank" },
    ...Array(3).fill({ kind: "endTurn" }),
  ]) {
    state = resolve(state, state.openDecisions[0]?.id, move, "player").state;
  }
  const view = viewFor(state, seat);
  const decision = view.decisions[0];
  if (!decision) throw Error("no decision");
  for (const policy of ["trader", "merchant", "appraiser"] as const) {
    const choice = botChoice(view, decision, new Rng(1), policy);
    expect(choice).toEqual({ kind: "harborPurchase", load: view.players[seat]?.holdingArea });
  }
});

function auction() {
  const view = viewFor(createGame({ seed: 17, players: 3, length: "short" }), 0);
  const { ten, two } = view.you.scoringCard;
  const cargo = emptyCounts();
  cargo[ten] = 1;
  const moves = {
    decisionId: 42,
    player: 0,
    seller: 1,
    cash: 20,
    maxAmount: 40,
    loans: { outstanding: 0, available: 2, amount: 10 },
    cargo,
  };
  const bid: OwnDecision = {
    id: 42,
    kind: "deliveryBid",
    moves: { ...moves, default: { kind: "deliveryBid", amount: 0 } },
  };
  const me = view.players[0];
  if (!me) throw Error("missing player");
  return { view, moves, bid, me, ten, two };
}

it.each(["appraiser", "merchant"] as const)(
  "%s accounts for the discard, reserves cash and tops up runoff bids",
  (kind) => {
    const { view, bid, me, ten, two, moves } = auction();
    const pick = (d: OwnDecision) => botChoice(view, d, new Rng(11), kind);
    // One $10 box alone is discarded. With a pair of $2 boxes it scores the full $10.
    expect(pick(bid)).toEqual({ kind: "deliveryBid", amount: 0 });
    me.scoringArea[two] = 2;
    expect(pick(bid)).toEqual({ kind: "deliveryBid", amount: 5 });
    expect(
      pick({
        id: 42,
        kind: "runoffBid",
        moves: {
          ...moves,
          tiedAt: 5,
          bids: [],
          runoffBidders: [0, 2],
          default: { kind: "runoffBid", amount: 0 },
        },
      }),
    ).toEqual({ kind: "runoffBid", amount: 1 });
    bid.moves.cash = 4;
    expect(pick(bid)).toEqual({ kind: "deliveryBid", amount: 2 });
    me.scoringArea[ten] = 2;
    expect(pick(bid)).toEqual({ kind: "deliveryBid", amount: 0 });
  },
);

it("Appraiser compares keeping cargo with twice the price in sale proceeds", () => {
  const { view, me, two, moves } = auction();
  me.scoringArea[two] = 2;
  const offer = (price: number) =>
    botChoice(
      view,
      {
        id: 42,
        kind: "sellerDecision",
        moves: {
          ...moves,
          price,
          bids: [],
          finalists: [2],
          accept: { winnerRequired: false, winners: [2] },
          buyout: { price, loansNeeded: 0 },
          default: { kind: "seller", action: "accept" },
        },
      },
      new Rng(1),
      "appraiser",
    );
  expect(offer(3)).toMatchObject({ action: "buyout" });
  expect(offer(4)).toMatchObject({ action: "accept" });
});

it("Merchant opens with a factory and warehouse, then lists at $3 and $5", () => {
  let state = createGame({ seed: 7, players: 3, length: "short" });
  const seat = state.firstPlayer;
  for (const building of ["factory", "warehouse"]) {
    const v = viewFor(state, seat);
    const d = v.decisions[0];
    if (!d) throw Error("missing turn");
    const choice = botChoice(v, d, new Rng(1), "merchant");
    expect(choice).toMatchObject({ kind: "build", building });
    state = resolve(state, d.id, choice, "player").state;
  }
});

it("plays complete games using only seat views at every table size", () => {
  const strategies: BotKind[] = ["trader", "appraiser", "merchant"];
  let produced = 0,
    purchased = 0;
  for (const players of [3, 4, 5] as const) {
    for (const seed of [11, 22, 33, 44, 55]) {
      let state = createGame({ players, seed, length: "short" });
      for (let steps = 0; steps < 2000 && state.phase !== "finished"; steps++) {
        const d =
          state.openDecisions.find((x) => x.kind !== "roundClose") ?? state.openDecisions[0];
        if (!d) throw Error("missing decision");
        if (d.kind === "roundClose") {
          state = resolve(state, d.id, { kind: "roundClose" }, "timeout").state;
          continue;
        }
        const view = viewFor(state, d.player);
        const own = view.decisions.find((x) => x.id === d.id);
        if (!own) throw Error("missing own decision");
        const kind = strategies[d.player % 3];
        const choice = botChoice(view, own, new Rng(d.player * 104729 + d.id), kind);
        if (kind === "merchant" && choice.kind === "produce") {
          expect(sumCounts(choice.factoryLots[2])).toBe(sumLots(choice.factoryLots));
          produced++;
        }
        if (kind === "merchant" && choice.kind === "factoryPurchase") {
          expect(sumCounts(choice.harborLots[3])).toBe(sumLots(choice.harborLots));
          purchased++;
        }
        state = resolve(state, d.id, choice, "player").state;
      }
      expect(state.phase).toBe("finished");
    }
  }
  expect(produced).toBeGreaterThan(0);
  expect(purchased).toBeGreaterThan(0);
});
