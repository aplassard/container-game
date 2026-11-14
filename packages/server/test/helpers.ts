// Shared test helpers: temporary game files, game setups, and a random client that plays from
// `stateFor` only (what an agent or the UI gets over the API), choosing with the engine's random
// driver.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Choice,
  createGame,
  type GameConfig,
  type GameState,
  type PlayerCount,
  resolve,
} from "@container/engine";
import { afterEach } from "vitest";
import { chooseFor, Rng, type Seat } from "../../engine/test/driver.js";
import { ManualClock } from "../src/clock.js";
import { GameServer, type ServerOptions } from "../src/game-server.js";
import type {
  Deadlines,
  GameSetup,
  OpenDecision,
  ResolutionRecord,
  SeatKind,
} from "../src/types.js";

export { Rng };

export const AGENT_MS = 90_000;
/** A seed long enough that a string scan for it cannot hit by accident; seat 0 starts (3 and 4 players). */
export const SECRET_SEED = 7_340_918_273_650;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fresh database path in a temporary directory removed after the test. */
export function tempDb(name = "game.sqlite"): string {
  const dir = mkdtempSync(join(tmpdir(), "container-server-"));
  dirs.push(dir);
  return join(dir, name);
}

export function tokenFor(seat: number): string {
  return `seat-${seat}-token-abcdefghijklmnop`;
}

export function setup(
  options: {
    players?: PlayerCount;
    length?: GameConfig["length"];
    seed?: number;
    kinds?: SeatKind[];
    deadlines?: Partial<Deadlines>;
  } = {},
): GameSetup {
  const players = options.players ?? 3;
  const kinds = options.kinds ?? Array.from({ length: players }, (): SeatKind => "agent");
  return {
    config: { players, length: options.length ?? "short", seed: options.seed ?? SECRET_SEED },
    seats: kinds.map((kind, seat) => ({ seat, name: `P${seat}`, kind, token: tokenFor(seat) })),
    deadlines: { agentMs: AGENT_MS, humanMs: null, ...options.deadlines },
  };
}

export function createServer(
  gameSetup: GameSetup = setup(),
  options: ServerOptions & { clock?: ManualClock } = {},
): { server: GameServer; clock: ManualClock; path: string } {
  const clock = options.clock ?? new ManualClock();
  const path = tempDb();
  const server = GameServer.create(path, gameSetup, { ...options, clock });
  return { server, clock, path };
}

/** The first open decision of `seat` in its own state, if any. */
export function ownDecision(server: GameServer, seat: number): OpenDecision | undefined {
  return server.stateFor(seat).decisions[0];
}

/** A random legal choice for `decision`, from the seat's own state only. */
export function chooseFromState(
  server: GameServer,
  seat: number,
  decision: OpenDecision,
  rng: Rng,
): Choice {
  const { view } = server.stateFor(seat);
  const me = view.players[seat];
  if (!me) throw new Error("no own board in the view");
  const s: Seat = {
    me,
    borrower: seat === 1,
    gameEndTriggered: view.turn.gameEndTriggered,
  };
  return chooseFor(decision, s, rng);
}

/** Every seat's open decisions, from each seat's own state. */
export function allOpen(server: GameServer): { seat: number; decision: OpenDecision }[] {
  return server
    .seatList()
    .flatMap(({ seat }) => server.stateFor(seat).decisions.map((decision) => ({ seat, decision })));
}

/**
 * One random step by a random seat with an open decision, from its own state. Returns false when
 * nobody has an open decision.
 */
export function randomStep(server: GameServer, rng: Rng): boolean {
  const open = allOpen(server);
  if (open.length === 0) return false;
  const { seat, decision } = rng.pick(open);
  const choice = chooseFromState(server, seat, decision, rng);
  const result = server.submit(seat, decision.id, choice);
  if (result.status !== "accepted") {
    throw new Error(`a choice from the state was not accepted: ${JSON.stringify(result)}`);
  }
  return true;
}

/**
 * Plays random steps from the seats' states until `done` holds (checked before each step).
 * Throws if the game ends or `maxSteps` pass first.
 */
export function playUntil(
  server: GameServer,
  rng: Rng,
  done: () => boolean,
  maxSteps = 5000,
): void {
  for (let i = 0; i < maxSteps; i++) {
    if (done()) return;
    if (!randomStep(server, rng)) throw new Error("the game ended before the condition held");
  }
  throw new Error("the condition did not hold within the step limit");
}

/** Plays random steps until the game is finished. */
export function playToEnd(server: GameServer, rng: Rng, maxSteps = 5000): void {
  playUntil(server, rng, () => server.phase === "finished", maxSteps);
}

/** The pure-engine replay of a resolution log. */
export function replayLog(config: GameConfig, log: readonly ResolutionRecord[]): GameState {
  let state = createGame(config);
  for (const r of log) state = resolve(state, r.decisionId, r.choice).state;
  return state;
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
