import {
  checkInvariants,
  createGame,
  emptyCounts,
  type PlayerCount,
  resolve,
  viewFor,
} from "@container/engine";
import { expect, it } from "vitest";
import { botChoice, Rng } from "../src/index.js";
import { sampleState } from "../src/sample.js";

it("compares the same candidates in each world and ignores unfinished rounds", () => {
  const state = createGame({ players: 3, seed: 41, length: "short" });
  const v = viewFor(state, state.firstPlayer);
  const d = v.decisions[0];
  if (d?.kind !== "turn") throw Error("no turn");
  const before = JSON.stringify(v);
  const search = (rollouts: number, limit = Infinity) => {
    let count = 0;
    const choice = botChoice(v, d, new Rng(7), "monte-carlo", {
      rollouts,
      stop: () => ++count > limit,
    });
    return { choice, count };
  };
  const first = search(1);
  expect(first.count).toBeGreaterThan(1);
  expect(search(3).count).toBe(first.count * 3);
  expect(search(3, first.count + 1).choice).toEqual(first.choice);
  expect(search(3, 0).choice).toEqual(botChoice(v, d, new Rng(7), "merchant"));
  expect(JSON.stringify(v)).toBe(before);
});

it("samples distinct cards and replays sealed rounds using only public bids", () => {
  const start = createGame({ players: 5, length: "short", seed: 12 });
  const seller = start.players[start.firstPlayer];
  if (!seller) throw Error("no seller");
  // Transfer one starting box to the seller's ship, then force a tied auction.
  seller.ship.cargo = seller.factoryLots[1];
  seller.factoryLots[1] = emptyCounts();
  let state = resolve(start, 0, { kind: "sail", to: "island" }, "player").state;
  const kinds = new Set<string>();
  while (state.delivery) {
    const open = state.openDecisions[0];
    if (!open) throw Error("missing open decision");
    if (open.kind === "roundClose") {
      state = resolve(state, open.id, { kind: "roundClose" }, "timeout").state;
      continue;
    }
    const v = viewFor(state, open.player);
    const d = v.decisions[0];
    if (!d || !(d.kind === "deliveryBid" || d.kind === "runoffBid" || d.kind === "sellerDecision"))
      throw Error("missing auction decision");
    kinds.add(d.kind);
    const sampled = sampleState(v, d, new Rng(17));
    checkInvariants(sampled);
    expect(new Set(sampled.players.map((p) => p.scoringCard)).size).toBe(5);
    expect(sampled.players[open.player]?.cash).toBe(v.you.cash);
    expect(viewFor(sampled, open.player)).toEqual(v);
    const choice = botChoice(v, d, new Rng(15), "monte-carlo", { rollouts: 1 });
    checkInvariants(resolve(state, d.id, choice, "player").state);
    if (d.kind === "sellerDecision") break;
    state = resolve(state, d.id, { kind: d.kind, amount: 2 }, "player").state;
  }
  expect([...kinds]).toEqual(["deliveryBid", "runoffBid", "sellerDecision"]);
});

it.each([3, 4, 5] as PlayerCount[])(
  "finishes a %i-player game with legal Monte Carlo moves",
  (players) => {
    let state = createGame({ players, length: "short", seed: 123 });
    let changed = 0;
    for (let step = 0; step < 1000 && state.phase !== "finished"; step++) {
      const d = state.openDecisions[0];
      if (!d) throw Error("missing decision");
      if (d.kind === "roundClose") {
        state = resolve(state, d.id, { kind: "roundClose" }, "timeout").state;
        continue;
      }
      const v = viewFor(state, d.player);
      const own = v.decisions[0];
      if (!own) throw Error("missing own decision");
      const strategy = d.player === 0 ? "monte-carlo" : d.player % 2 ? "merchant" : "appraiser";
      const choice = botChoice(v, own, new Rng(d.id), strategy, { rollouts: 1 });
      if (
        d.player === 0 &&
        JSON.stringify(choice) !== JSON.stringify(botChoice(v, own, new Rng(d.id), "merchant"))
      )
        changed++;
      state = resolve(state, d.id, choice, "player").state;
    }
    expect(state.phase).toBe("finished");
    expect(changed).toBeGreaterThan(0);
    checkInvariants(state);
  },
);
