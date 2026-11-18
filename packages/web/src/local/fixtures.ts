// Demo fixtures (dev/demo mode only): `?demo=1&fixture=<name>` replays a seeded bot game until the
// human seat owes a rare decision (or the game is over), then hands the seat to the person, so
// every dialog and the final scoring can be seen, screenshot and tested without waiting for luck.

import type { DecisionKind, PlayerCount } from "@container/engine";
import { LocalClient } from "./local-client.js";

export type FixtureName =
  | "returnPlacement"
  | "bankPlacement"
  | "seizure"
  | "deliveryBid"
  | "finished";

interface FixtureSpec {
  /** Seeds known (from a scan) to reach the situation; tried in order. */
  seeds: readonly number[];
  players: PlayerCount;
  length: "short" | "standard";
  kind: DecisionKind | "finished";
}

export const FIXTURES: Record<FixtureName, FixtureSpec> = {
  returnPlacement: { seeds: [50, 149], players: 3, length: "standard", kind: "returnPlacement" },
  bankPlacement: { seeds: [18], players: 3, length: "standard", kind: "bankPlacement" },
  seizure: { seeds: [226], players: 3, length: "standard", kind: "seizure" },
  // A delivery auction with three bidders: the others bid in private (R-AUC-7).
  deliveryBid: { seeds: [1, 2, 3, 4], players: 4, length: "short", kind: "deliveryBid" },
  finished: { seeds: [5], players: 3, length: "short", kind: "finished" },
};

export function isFixture(name: string | null): name is FixtureName {
  return name !== null && name in FIXTURES;
}

/**
 * Plays seed `seed` with bots on every seat until the human (seat 0) owes `kind` (then the seat is
 * handed back) or the game ends. Returns the client positioned there, or null if never reached.
 */
export function playUntil(
  seed: number,
  players: PlayerCount,
  length: "short" | "standard",
  kind: DecisionKind | "finished",
  botDelayMs = 700,
  maxSteps = 4000,
  bidWindowMs?: number,
): LocalClient | null {
  const client = new LocalClient({
    seed,
    players,
    length,
    human: 0,
    autoplayHuman: true,
    botDelayMs,
    paused: true,
    ...(bidWindowMs === undefined ? {} : { bidWindowMs }),
  });
  for (let i = 0; i < maxSteps; i++) {
    if (kind === "finished" ? client.finished : client.humanOwes(kind)) {
      client.setAutoplay(false);
      client.resume();
      return client;
    }
    if (client.finished) break;
    // The human seat's own decision of `kind` must not be played by its bot: stop before it.
    if (!client.step()) break;
  }
  client.close();
  return null;
}

export function fixtureClient(
  name: FixtureName,
  botDelayMs: number,
  bidWindowMs?: number,
): LocalClient | null {
  const spec = FIXTURES[name];
  for (const seed of spec.seeds) {
    const c = playUntil(seed, spec.players, spec.length, spec.kind, botDelayMs, 4000, bidWindowMs);
    if (c) return c;
  }
  return null;
}
