// Sea map geometry in map units (the map is 1200 × 520). Pure, so it is easy to test.
//
// Every place a ship can be has its own region, and the regions never overlap (a geometry test
// checks every slot of every place for 3, 4 and 5 players):
//   Container Island docks  x 390–522   (a column beside the island, one berth per ship)
//   open sea                 x 524–816   (two columns × three rows, one fixed slot per seat)
//   Off-Shore Bank moorings  x 879–1171, y 285–361 (under the Bank lots, ships drawn smaller)
//   harbor berths            along the quay, y ≥ 380 (a lone ship full size, more side by side)

import type { PlayerId, PublicPlayer, ShipLocation } from "@container/engine";

export const MAP_W = 1200;
export const MAP_H = 520;

export interface Point {
  x: number;
  y: number;
}

/** A ship's centre and drawing scale (1 = full size). */
export interface ShipSlot extends Point {
  scale: number;
}

/** A ship at scale 1, in map units (hull, deck and name plate). */
export const SHIP_W = 132;
export const SHIP_H = 50;

/** Where berths start and end along the quay at the bottom. */
export const QUAY = { x0: 452, x1: 1188, y: 468 };

/** The Bank's six lots: two rows of three. */
export const BANK = { x0: 878, lotW: 92, gap: 8, y0: 70, lotH: 96 };

export const ISLAND_DOCK_X = 456;
const OCEAN_SLOTS: readonly Point[] = [
  { x: 590, y: 150 },
  { x: 750, y: 150 },
  { x: 590, y: 225 },
  { x: 750, y: 225 },
  { x: 590, y: 300 },
  { x: 750, y: 300 },
];
/** Where the open sea's label and hotspot go. */
export const OCEAN_LABEL: Point = { x: 670, y: 76 };
export const OCEAN_CENTER: Point = { x: 670, y: 225 };
/** Just below the last occupied dock when four other ships are at the island. */
export const ISLAND_TARGET: Point = { x: ISLAND_DOCK_X, y: 362 };
export const BANK_MOORING_CENTER: Point = { x: 1025, y: 323 };

export function berthCenter(player: PlayerId, players: number): number {
  const w = (QUAY.x1 - QUAY.x0) / players;
  return QUAY.x0 + (player + 0.5) * w;
}

function sameLocation(a: ShipLocation, b: ShipLocation): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.harbor === b.harbor;
}

/** Slot `idx` of the open sea, the island docks or the Bank (the idx-th ship there, seat order). */
export function slotAt(loc: "ocean" | "island" | "bank", idx: number, seat: PlayerId): ShipSlot {
  if (loc === "ocean") {
    // A fixed slot per seat: ships do not shuffle when another one leaves.
    const p = OCEAN_SLOTS[seat % OCEAN_SLOTS.length] ?? OCEAN_CENTER;
    return { ...p, scale: 1 };
  }
  if (loc === "island") return { x: ISLAND_DOCK_X, y: 106 + idx * 60, scale: 1 };
  return { x: 925 + (idx % 3) * 100, y: 302 + Math.floor(idx / 3) * 42, scale: 0.68 };
}

/** Ships moored at one harbor: full size when alone, else two per row, smaller. */
export function harborSlot(harbor: PlayerId, idx: number, count: number, n: number): ShipSlot {
  const cx = berthCenter(harbor, n);
  if (count <= 1) return { x: cx, y: 422, scale: 1 };
  const w = (QUAY.x1 - QUAY.x0) / n;
  const scale = Math.min(0.6, (w - 6) / (2 * SHIP_W));
  const dx = (SHIP_W * scale) / 2 + 1;
  const col = idx % 2;
  const row = Math.floor(idx / 2);
  return { x: cx + (col === 0 ? -dx : dx), y: 432 - row * 33, scale };
}

/**
 * The centre and scale of a player's ship. Ships at the same place take the place's slots in seat
 * order, so they never overlap each other or another place.
 */
export function shipSlot(players: readonly PublicPlayer[], seat: PlayerId): ShipSlot {
  const me = players[seat];
  if (!me) return { ...OCEAN_CENTER, scale: 1 };
  const loc = me.ship.location;
  const here = players.filter((p) => sameLocation(p.ship.location, loc)).map((p) => p.id);
  const idx = Math.max(0, here.indexOf(seat));
  if (typeof loc === "object") return harborSlot(loc.harbor, idx, here.length, players.length);
  return slotAt(loc, idx, seat);
}

/** Just the centre. */
export function shipPoint(players: readonly PublicPlayer[], seat: PlayerId): Point {
  const s = shipSlot(players, seat);
  return { x: s.x, y: s.y };
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function slotRect(s: ShipSlot): Rect {
  const w = (SHIP_W * s.scale) / 2;
  const h = (SHIP_H * s.scale) / 2;
  return { x0: s.x - w, y0: s.y - h, x1: s.x + w, y1: s.y + h };
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

export function pct(p: Point): { left: string; top: string } {
  return { left: `${(p.x / MAP_W) * 100}%`, top: `${(p.y / MAP_H) * 100}%` };
}
