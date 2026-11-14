// Property test of the options layer over whole random games: at every step, for every seat, every
// option of every own open decision expands (with default and random parameters) into a choice the
// engine's `validate` accepts; and a scripted policy that only ever picks menu options plays the
// games to `finished`.

import {
  createGame,
  type GameState,
  resolve,
  validate,
  viewFor,
} from "@container/engine";
import { describe, expect, it } from "vitest";
import { buildMenu, expandPick, type Params } from "../src/options.js";
import { Rng, scriptedPick } from "../src/policy.js";

function randomParams(rng: Rng): Params {
  const pick = rng.int(0, 7);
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
    default:
      return {};
  }
}

/** Plays one game through the options layer, checking every option at every step. */
function playGame(seed: number, players: 3 | 4 | 5, maxSteps: number): { state: GameState; steps: number; checked: number } {
  let state = createGame({ players, length: "short", seed });
  const rng = new Rng(seed * 7919 + 1);
  let checked = 0;
  let steps = 0;
  for (; steps < maxSteps && state.phase !== "finished"; steps++) {
    const open = state.openDecisions;
    expect(open.length).toBeGreaterThan(0);
    for (let seat = 0; seat < players; seat++) {
      const view = viewFor(state, seat);
      for (const decision of view.decisions) {
        const menu = buildMenu(view, decision);
        expect(menu.options.length).toBeGreaterThan(0);
        expect(validate(state, decision.id, menu.fallback)).toEqual({ ok: true });
        for (const option of menu.options) {
          const expanded = option.expand({});
          if (!expanded.ok) throw new Error(`seed ${seed} step ${steps}: ${option.id} failed: ${expanded.reason}`);
          const v = validate(state, decision.id, expanded.choice);
          if (!v.ok) {
            throw new Error(`seed ${seed} step ${steps}: ${option.id} -> ${JSON.stringify(expanded.choice)}: ${v.reason}`);
          }
          // Random parameters may be refused by the options layer, never produce an illegal choice.
          const params = randomParams(rng);
          const withParams = expandPick(menu, option.id, params);
          if (withParams.ok) {
            const vp = validate(state, decision.id, withParams.choice);
            if (!vp.ok) {
              throw new Error(`seed ${seed}: ${option.id} ${JSON.stringify(params)} -> ${vp.reason}`);
            }
          }
          checked += 2;
        }
      }
    }
    // The owner of a random open decision moves, through the options layer only.
    const decision = open[rng.int(0, open.length - 1)];
    if (!decision) throw new Error("no decision");
    const view = viewFor(state, decision.player);
    const own = view.decisions.find((d) => d.id === decision.id);
    if (!own) throw new Error("decision not in its owner's view");
    const menu = buildMenu(view, own);
    const pick = scriptedPick(view, own, menu, rng);
    const expanded = expandPick(menu, pick.option, pick.params);
    if (!expanded.ok) throw new Error(`scripted pick ${pick.option} failed: ${expanded.reason}`);
    state = resolve(state, decision.id, expanded.choice).state;
  }
  return { state, steps, checked };
}

describe("options layer over whole games", () => {
  for (const [seed, players] of [
    [1, 3],
    [2, 3],
    [3, 4],
    [4, 5],
  ] as const) {
    it(`seed ${seed}, ${players} players: every option is legal and the game finishes`, () => {
      const { state, steps, checked } = playGame(seed, players, 6000);
      expect(state.phase, `after ${steps} steps`).toBe("finished");
      expect(checked).toBeGreaterThan(100);
    });
  }
});
