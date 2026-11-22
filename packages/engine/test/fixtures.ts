// Hand-built states and assertions for the decision-loop tests (helpers.ts holds the fixtures of
// the invariant tests). Every `give*` helper moves the difference from or to the supply, so the
// states it builds keep every invariant.

import { expect } from "vitest";
import { checkMove } from "../src/decisions.js";
import {
  type BankLotIndex,
  type Color,
  type ColorCounts,
  checkInvariants,
  createGame,
  emptyCounts,
  emptyFactoryLots,
  emptyHarborLots,
  type FactoryLots,
  type GameEvent,
  type GameState,
  type HarborLots,
  IllegalMoveError,
  MAX_LOANS,
  type PlayerState,
  resolve,
  type TileContainers,
  validate,
} from "../src/index.js";

export const COLOR_LIST: readonly Color[] = ["red", "yellow", "green", "blue", "white"];

export function counts(partial: Partial<ColorCounts> = {}): ColorCounts {
  return { ...emptyCounts(), ...partial };
}

/** Factory lots from a sparse map: `factory({ 1: { red: 2 } })` puts 2 red in the $2 lot. */
export function factory(
  partial: Partial<Record<0 | 1 | 2 | 3, Partial<ColorCounts>>> = {},
): FactoryLots {
  const lots = emptyFactoryLots();
  for (const [i, c] of Object.entries(partial)) lots[Number(i)] = counts(c);
  return lots;
}

export function harbor(
  partial: Partial<Record<0 | 1 | 2 | 3 | 4, Partial<ColorCounts>>> = {},
): HarborLots {
  const lots = emptyHarborLots();
  for (const [i, c] of Object.entries(partial)) lots[Number(i)] = counts(c);
  return lots;
}

export function player(state: GameState, id: number): PlayerState {
  const p = state.players[id];
  if (!p) throw new Error(`no player ${id}`);
  return p;
}

function totals(lots: readonly ColorCounts[]): ColorCounts {
  const t = emptyCounts();
  for (const lot of lots) for (const c of COLOR_LIST) t[c] += lot[c];
  return t;
}

/** Replaces a container location, moving the colour differences from/to the supply. */
function swap(state: GameState, before: ColorCounts, after: ColorCounts): void {
  for (const c of COLOR_LIST) state.supply.containers[c] -= after[c] - before[c];
}

export function giveFactoryLots(state: GameState, id: number, lots: FactoryLots): void {
  const p = player(state, id);
  swap(state, totals(p.factoryLots), totals(lots));
  p.factoryLots = lots;
}

export function giveHarborLots(state: GameState, id: number, lots: HarborLots): void {
  const p = player(state, id);
  swap(state, totals(p.harborLots), totals(lots));
  p.harborLots = lots;
}

export function giveCargo(state: GameState, id: number, cargo: Partial<ColorCounts>): void {
  const p = player(state, id);
  swap(state, p.ship.cargo, counts(cargo));
  p.ship.cargo = counts(cargo);
}

export function giveHolding(state: GameState, id: number, holding: Partial<ColorCounts>): void {
  const p = player(state, id);
  swap(state, p.holdingArea, counts(holding));
  p.holdingArea = counts(holding);
}

export function setCash(state: GameState, id: number, cash: number): void {
  const p = player(state, id);
  state.supply.cash -= cash - p.cash;
  p.cash = cash;
}

/** Sets a player's factories (taking them from the supply) and warehouse count. */
export function setBuildings(
  state: GameState,
  id: number,
  factories: Color[],
  warehouses = 1,
): void {
  const p = player(state, id);
  for (const c of p.factories) state.supply.factories[c] += 1;
  for (const c of factories) state.supply.factories[c] -= 1;
  p.factories = [...factories];
  state.supply.warehouses -= warehouses - p.warehouses;
  p.warehouses = warehouses;
}

/** Leaves exactly `n` containers of `color` in the supply (the rest go to a Bank container lot). */
export function setSupply(state: GameState, color: Color, n: number): void {
  const moved = state.supply.containers[color] - n;
  state.supply.containers[color] = n;
  state.bank.containerLots[2][color] += moved;
}

/**
 * A 3-player standard game where player 0 is first and owns a red factory, player 1 green and
 * player 2 blue, each with 1 container in the $2 factory lot, $20 cash and 1 warehouse.
 */
export function fixture(): GameState {
  const state = createGame({ players: 3, length: "standard", seed: 11 });
  const colors: Color[] = ["red", "green", "blue"];
  colors.forEach((color, id) => {
    setBuildings(state, id, [color]);
    giveFactoryLots(state, id, factory({ 1: { [color]: 1 } }));
  });
  state.firstPlayer = 0;
  state.turn.activePlayer = 0;
  state.openDecisions = [{ id: 0, kind: "turn", player: 0 }];
  checkInvariants(state);
  return state;
}

/** Player 0's turn: every player broke, at 2 loans, with empty boards; no auction is active. */
export function dead(): GameState {
  const state = fixture();
  for (const p of state.players) {
    giveFactoryLots(state, p.id, factory());
    setCash(state, p.id, 0);
    setLoans(state, p.id, MAX_LOANS);
  }
  return state;
}

export function openId(state: GameState): number {
  const [decision] = state.openDecisions;
  if (!decision) throw new Error("no open decision");
  return decision.id;
}

/** Resolves the open decision; the choice must be legal. Checks invariants on the result. */
export function play(state: GameState, choice: unknown): { state: GameState; events: GameEvent[] } {
  const id = openId(state);
  const verdict = validate(state, id, choice);
  if (!verdict.ok) throw new Error(`expected a legal choice, got: ${verdict.reason}`);
  const result = resolve(deepFreeze(structuredCloneJson(state)), id, choice, "player");
  checkInvariants(result.state);
  return result;
}

/** Plays a sequence of choices from `state`. */
export function playAll(state: GameState, choices: unknown[]): GameState {
  return choices.reduce<GameState>((s, c) => play(s, c).state, state);
}

/** The choice is rejected by validate with a reason matching `reason`, resolve throws, nothing changes. */
export function expectRejected(
  state: GameState,
  choice: unknown,
  reason: string | RegExp,
  decisionId: unknown = openId(state),
): void {
  const before = structuredCloneJson(state);
  // The strict entry point must agree, and must not throw (an exception there is an engine bug).
  expect(checkMove(state, decisionId, choice).ok).toBe(false);
  const verdict = validate(state, decisionId, choice);
  expect(verdict.ok).toBe(false);
  if (verdict.ok) return;
  if (typeof reason === "string") expect(verdict.reason).toContain(reason);
  else expect(verdict.reason).toMatch(reason);
  expect(() => resolve(state, decisionId, choice, "player")).toThrow(IllegalMoveError);
  expect(state).toEqual(before);
}

export function structuredCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

export function eventTypes(events: GameEvent[]): string[] {
  return events.map((e) => e.type);
}

export function giveScoring(state: GameState, id: number, scoring: Partial<ColorCounts>): void {
  const p = player(state, id);
  swap(state, p.scoringArea, counts(scoring));
  p.scoringArea = counts(scoring);
}

/** Loans are only cards: setting the count changes no cash (the cash came and went earlier). */
export function setLoans(state: GameState, id: number, loans: number): void {
  player(state, id).loans = loans;
}

/** An active auction on Bank container lot `lot`: `holder` moved `cash` from hand onto the cash bid tile. */
export function cashBid(state: GameState, holder: number, lot: 0 | 1 | 2, cash: number): void {
  player(state, holder).cash -= cash;
  state.bank.auctionTokens -= 1;
  state.bank.auctions.push({ lotKind: "container", lot, holder, cash });
}

/**
 * An active auction on Bank cash lot `lot`: `holder` moved one `color` container from factory lot
 * `from` onto the container bid tile, leaving a reserve token there (pg. 13).
 */
export function containerBid(
  state: GameState,
  holder: number,
  lot: 0 | 1 | 2,
  color: Color,
  from: 0 | 1 | 2 | 3 = 1,
): void {
  const p = player(state, holder);
  p.factoryLots[from][color] -= 1;
  p.reserveTokens.factory[from] += 1;
  const tile = { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
  tile.factory[from][color] = 1;
  state.bank.auctionTokens -= 1;
  state.bank.auctions.push({ lotKind: "cash", lot, holder, containers: tile });
}

/** Ends player 0's turn in `state` (a fixture), so player 1's turn starts; checks invariants. */
export function startTurnOf1(state: GameState): { state: GameState; events: GameEvent[] } {
  return play(state, { kind: "endTurn" });
}

/** A container bid by `holder` on cash lot `lot`, moved from its lots with reserve tokens. */
export function placeContainerBid(
  state: GameState,
  holder: number,
  lot: BankLotIndex,
  containers: TileContainers,
): void {
  const p = player(state, holder);
  for (const district of ["factory", "harbor"] as const) {
    containers[district].forEach((bid, i) => {
      const from = p[district === "factory" ? "factoryLots" : "harborLots"][i];
      if (!from) throw new Error("no lot");
      for (const c of Object.keys(bid) as Color[]) from[c] -= bid[c];
      p.reserveTokens[district][i] =
        (p.reserveTokens[district][i] ?? 0) + Object.values(bid).reduce((a, b) => a + b, 0);
    });
  }
  state.bank.auctionTokens -= 1;
  state.bank.auctions.push({ lotKind: "cash", lot, holder, containers });
}
