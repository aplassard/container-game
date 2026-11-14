// Sea map geometry in map units (the map is 1200 × 520). Pure, so it is easy to test.

import type { PlayerId, PublicPlayer, ShipLocation } from "@container/engine";

export const MAP_W = 1200;
export const MAP_H = 520;

export interface Point {
  x: number;
  y: number;
}

/** Where berths start and end along the quay at the bottom. */
export const QUAY = { x0: 452, x1: 1188, y: 468 };

export function berthCenter(player: PlayerId, players: number): number {
  const w = (QUAY.x1 - QUAY.x0) / players;
  return QUAY.x0 + (player + 0.5) * w;
}

function sameLocation(a: ShipLocation, b: ShipLocation): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.harbor === b.harbor;
}

/**
 * The centre of a player's ship. Ships at the same place are spread out in seat order so they
 * never overlap.
 */
export function shipPoint(players: readonly PublicPlayer[], seat: PlayerId): Point {
  const me = players[seat];
  if (!me) return { x: 600, y: 260 };
  const loc = me.ship.location;
  const here = players.filter((p) => sameLocation(p.ship.location, loc)).map((p) => p.id);
  const idx = Math.max(0, here.indexOf(seat));
  const n = players.length;
  if (loc === "ocean") {
    const angle = (seat / n) * Math.PI * 2 - Math.PI / 2;
    return { x: 640 + Math.cos(angle) * 140, y: 236 + Math.sin(angle) * 96 };
  }
  if (loc === "island") return { x: 456, y: 118 + idx * 64 };
  if (loc === "bank") return { x: 852 + idx * 30, y: 322 + idx * 40 };
  return { x: berthCenter(loc.harbor, n), y: 412 - idx * 46 };
}

export function pct(p: Point): { left: string; top: string } {
  return { left: `${(p.x / MAP_W) * 100}%`, top: `${(p.y / MAP_H) * 100}%` };
}
