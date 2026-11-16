// Which containers fly where for a batch of events. Pure: maps each event to flights between
// DOM anchors (`data-anchor`), which the Animator measures before and after the board updates.

import type { Color, ColorCounts, GameEvent, TileContainers } from "@container/engine";
import { COLORS } from "../game/counts.js";

export interface Flight {
  from: string;
  to: string;
  color: Color;
}

function unitsOf(counts: ColorCounts): Color[] {
  const out: Color[] = [];
  for (const c of COLORS) for (let i = 0; i < counts[c]; i++) out.push(c);
  return out;
}

function fromLots(
  lots: readonly ColorCounts[],
  anchor: (lot: number) => string,
  to: string,
): Flight[] {
  const out: Flight[] = [];
  lots.forEach((lot, i) => {
    for (const color of unitsOf(lot)) out.push({ from: anchor(i), to, color });
  });
  return out;
}

function tileFlights(player: number, tile: TileContainers, to: string): Flight[] {
  return [
    ...fromLots(tile.factory, (i) => `factory:${player}:${i}`, to),
    ...fromLots(tile.harbor, (i) => `harbor:${player}:${i}`, to),
  ];
}

const MAX_FLIGHTS = 24;

export function flightsFor(events: readonly GameEvent[]): Flight[] {
  const out: Flight[] = [];
  for (const e of events) {
    switch (e.type) {
      case "produced":
        for (const color of e.colors)
          out.push({ from: `supply:${color}`, to: `factory:${e.player}`, color });
        break;
      case "factoryPurchased":
        out.push(...fromLots(e.bought, (i) => `factory:${e.seller}:${i}`, `harbor:${e.buyer}`));
        break;
      case "harborPurchased":
        out.push(...fromLots(e.bought, (i) => `harbor:${e.seller}:${i}`, `ship:${e.buyer}`));
        break;
      case "loaded":
        for (const color of unitsOf(e.containers)) {
          out.push({ from: `holding:${e.player}`, to: `ship:${e.player}`, color });
        }
        break;
      case "deliverySettled":
        for (const color of unitsOf(e.containers)) {
          out.push({ from: `ship:${e.seller}`, to: `island:${e.to}`, color });
        }
        break;
      case "auctionStarted":
      case "outbid":
        if (e.auction.lotKind === "cash") {
          out.push(...tileFlights(e.player, e.auction.containers, `bank-cash:${e.auction.lot}`));
        }
        break;
      case "auctionWon":
        if (e.lotKind === "container") {
          for (const color of unitsOf(e.won)) {
            out.push({ from: `bank-c:${e.lot}`, to: `holding:${e.player}`, color });
          }
        } else {
          for (const p of e.paid) {
            out.push({ from: `bank-cash:${e.lot}`, to: `bank-c:${p.lot}`, color: p.color });
          }
        }
        break;
      case "containersSeized":
        e.containers.forEach((c, i) => {
          const place = e.placements[i];
          const from =
            c.location === "scoringArea"
              ? `island:${e.player}`
              : c.location === "ship"
                ? `ship:${e.player}`
                : c.location === "holdingArea"
                  ? `holding:${e.player}`
                  : `${c.location}:${e.player}${c.lot === null ? "" : `:${c.lot}`}`;
          out.push({ from, to: place ? `bank-c:${place.lot}` : "bank-c:0", color: c.color });
        });
        break;
      default:
        break;
    }
  }
  // The newest flights: those are what just happened.
  return out.slice(-MAX_FLIGHTS);
}
