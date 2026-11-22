// Property test of the options layer over whole random games: at every step, for every seat, every
// option of every own open decision expands (with default and random parameters) into a choice the
// engine's `validate` accepts; and a scripted policy that only ever picks menu options plays the
// games to `finished`. Borrower games add debt so that seizure decisions are covered too.

import { createGame, type GameState, resolve, validate, viewFor } from "@container/engine";
import { describe, expect, it } from "vitest";
import { buildMenu, expandPick, type Params } from "../src/options.js";
import { Rng, scriptedPick } from "../src/policy.js";

const COLOR_NAMES = ["red", "yellow", "green", "blue", "white"] as const;

function randomCounts(rng: Rng): Record<string, number> {
  const out: Record<string, number> = {};
  const n = rng.int(1, 3);
  for (let i = 0; i < n; i++) out[COLOR_NAMES[rng.int(0, 4)] ?? "red"] = rng.int(0, 3);
  return out;
}

function randomParams(rng: Rng): Params {
  const pick = rng.int(0, 13);
  switch (pick) {
    case 0:
      return { price: rng.int(1, 6) };
    case 1:
      return { prices: { red: rng.int(1, 6), blue: rng.int(1, 6) } };
    case 2:
      return { count: rng.int(0, 6) };
    case 3:
      return { resale: rng.int(1, 7), color: ["red", "green", "white", "pink"][rng.int(0, 3)] };
    case 4:
      return { amount: rng.int(-1, 60), bid: rng.int(0, 40) };
    case 5:
      return { factoryPrice: rng.int(1, 4), harborPrice: rng.int(2, 6) };
    case 6:
      return { take: randomCounts(rng) };
    case 7:
      return { take: JSON.stringify(randomCounts(rng)), maxPrice: rng.int(1, 6) };
    case 8:
      return { take: randomCounts(rng), resale: { red: rng.int(2, 6), white: rng.int(1, 7) } };
    case 9:
      return { maxPrice: rng.int(0, 7), count: rng.int(1, 5) };
    case 10:
      return { give: randomCounts(rng) };
    case 11:
      return { load: rng.int(0, 1) === 0 ? randomCounts(rng) : {} };
    case 12:
      return { take: "two reds please", give: [1, 2], load: "x" };
    default:
      return {};
  }
}

/** Plays one game through the options layer, checking every option at every step. */
const seenKinds = new Set<string>();
const seenOptions = new Set<string>();
/** Parameter names that produced at least one accepted (and legal) expansion. */
const seenParams = new Set<string>();

function playGame(
  seed: number,
  players: 3 | 4 | 5,
  length: "short" | "standard" | "extended",
  maxSteps: number,
  borrower = false,
): { state: GameState; steps: number; checked: number } {
  let state = createGame({ players, length, seed });
  const rng = new Rng(seed * 7919 + 1);
  let checked = 0;
  const recent: string[] = [];
  let steps = 0;
  for (; steps < maxSteps && state.phase !== "finished"; steps++) {
    const open = state.openDecisions;
    expect(open.length).toBeGreaterThan(0);
    for (let seat = 0; seat < players; seat++) {
      const view = viewFor(state, seat);
      for (const decision of view.decisions) {
        const menu = buildMenu(view, decision);
        seenKinds.add(decision.kind);
        for (const o of menu.options)
          seenOptions.add(
            o.id.replace(/P\d+/, "P").replace(/-(red|yellow|green|blue|white|I|II|III)$/, ""),
          );
        expect(menu.options.length).toBeGreaterThan(0);
        expect(validate(state, decision.id, menu.fallback)).toEqual({ ok: true });
        for (const option of menu.options) {
          const expanded = option.expand({});
          if (!expanded.ok)
            throw new Error(`seed ${seed} step ${steps}: ${option.id} failed: ${expanded.reason}`);
          const v = validate(state, decision.id, expanded.choice);
          if (!v.ok) {
            throw new Error(
              `seed ${seed} step ${steps}: ${option.id} -> ${JSON.stringify(expanded.choice)}: ${v.reason}`,
            );
          }
          // Random parameters may be refused by the options layer, never produce an illegal choice.
          for (let k = 0; k < 3; k++) {
            const params = randomParams(rng);
            const withParams = expandPick(menu, option.id, params);
            if (withParams.ok) {
              const vp = validate(state, decision.id, withParams.choice);
              if (!vp.ok) {
                throw new Error(
                  `seed ${seed}: ${option.id} ${JSON.stringify(params)} -> ${vp.reason}`,
                );
              }
              for (const key of Object.keys(params))
                seenParams.add(`${option.id.split("-")[0]}:${key}`);
            }
          }
          checked += 2;
        }
      }
    }
    // The owner of a random open decision moves, through the options layer only. With nothing
    // left to decide, a sealed round closes at its fixed time, as the server closes it.
    const decidable = open.filter((d) => d.kind !== "roundClose");
    if (decidable.length === 0) {
      const close = open[0];
      if (!close) throw new Error("no decision");
      state = resolve(state, close.id, { kind: "roundClose" }, "player").state;
      continue;
    }
    const decision = decidable[rng.int(0, decidable.length - 1)];
    if (!decision) throw new Error("no decision");
    const view = viewFor(state, decision.player);
    const own = view.decisions.find((d) => d.id === decision.id);
    if (!own) throw new Error("decision not in its owner's view");
    const menu = buildMenu(view, own);
    let pick = scriptedPick(view, own, menu, rng);
    // A borrower (seat 0 in some games) takes every loan it can and bids big, so the games reach
    // forced loans, defaults and seizure decisions.
    if (borrower && decision.player === 0) {
      if (menu.options.some((o) => o.id === "loan") && rng.next() < 0.6) {
        pick = { option: "loan", params: { count: 2 } };
      } else if (own.kind === "deliveryBid" || own.kind === "runoffBid") {
        pick = { option: "bid", params: { amount: own.moves.maxAmount } };
      }
    }
    let expanded = expandPick(menu, pick.option, pick.params);
    if (!expanded.ok && pick.option === "loan") expanded = expandPick(menu, "loan", {});
    if (!expanded.ok) throw new Error(`scripted pick ${pick.option} failed: ${expanded.reason}`);
    recent.push(`${decision.player}:${pick.option}`);
    if (recent.length > 30) recent.shift();
    state = resolve(state, decision.id, expanded.choice, "player").state;
  }
  if (state.phase !== "finished") {
    const summary = state.players.map(
      (p) => `cash ${p.cash} loans ${p.loans} f ${p.factories.length}`,
    );
    console.log(
      seed,
      summary.join(" | "),
      JSON.stringify(state.supply.containers),
      recent.join(" "),
    );
  }
  return { state, steps, checked };
}

describe("options layer over whole games", () => {
  const lengths = ["short", "standard", "extended"] as const;
  const counts = [3, 4, 5] as const;
  for (let seed = 1; seed <= 18; seed++) {
    const players = counts[seed % 3] ?? 3;
    const length = lengths[Math.floor(seed / 3) % 3] ?? "short";
    it(`seed ${seed}, ${players} players, ${length}: every option is legal and the game finishes`, () => {
      const { state, steps, checked } = playGame(seed, players, length, 20_000);
      expect(state.phase, `after ${steps} steps`).toBe("finished");
      expect(checked).toBeGreaterThan(100);
    });
  }
  // Debt-heavy games: they reach forced loans, defaults and seizure decisions, and finish like
  // any other (a dead economy ends the game too, R-RULE-36).
  for (let seed = 101; seed <= 106; seed++) {
    const players = counts[seed % 3] ?? 3;
    it(`borrower game seed ${seed}, ${players} players: every option is legal and the game finishes`, () => {
      const { state, steps, checked } = playGame(seed, players, "short", 20_000, true);
      expect(state.phase, `after ${steps} steps`).toBe("finished");
      expect(checked).toBeGreaterThan(100);
    });
  }
  it("covers every decision kind, the main options, and the new parameters", () => {
    for (const kind of ["turn", "deliveryBid", "sellerDecision", "bankPlacement", "seizure"]) {
      expect(seenKinds).toContain(kind);
    }
    for (const id of [
      "end",
      "produce",
      "buy-P",
      "sail-ocean",
      "deliver",
      "sail-P-buy",
      "harbor-buy",
      "bank-goods",
      "bank-cash",
      "sail-bank",
      "bid",
      "accept",
      "warehouse",
      "factory",
      "default",
    ]) {
      expect(seenOptions).toContain(id);
    }
    for (const p of [
      "buy:take",
      "buy:maxPrice",
      "buy:resale",
      "harbor:take",
      "sail:take",
      "bank:give",
      "sail:load",
    ]) {
      expect(seenParams).toContain(p);
    }
  });
});
