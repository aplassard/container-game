// Plain-language lines for the event log. Written for people, not for debugging: names, colours
// and dollars, no ids. Returns null for bookkeeping events the log does not show.

import type {
  Color,
  ColorCounts,
  GameEvent,
  PlayerId,
  ShipLocation,
  TileContainers,
} from "@container/engine";
import { COLORS, sumCounts, totals } from "./counts.js";

export type LogIcon =
  | "turn"
  | "build"
  | "produce"
  | "buy"
  | "sail"
  | "loan"
  | "bank"
  | "auction"
  | "deliver"
  | "money"
  | "warning"
  | "end";

export interface LogLine {
  icon: LogIcon;
  text: string;
  /** Lines about the viewer read slightly brighter. */
  mine: boolean;
  /** Headline lines (turn starts, deliveries, game end) are set apart. */
  major: boolean;
}

export type NameOf = (player: PlayerId) => string;

export function countsText(counts: ColorCounts): string {
  const parts = COLORS.filter((c) => counts[c] > 0).map((c) => `${counts[c]} ${c}`);
  if (parts.length === 0) return "nothing";
  if (parts.length === 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function containers(n: number): string {
  return n === 1 ? "1 container" : `${n} containers`;
}

function colorsText(colors: readonly Color[]): string {
  return countsText(
    colors.reduce(
      (acc, c) => {
        acc[c] += 1;
        return acc;
      },
      { red: 0, yellow: 0, green: 0, blue: 0, white: 0 } as ColorCounts,
    ),
  );
}

export function placeText(loc: ShipLocation, nameOf: NameOf, possessive = true): string {
  if (loc === "ocean") return "the open sea";
  if (loc === "island") return "Container Island";
  if (loc === "bank") return "the Off-Shore Bank";
  return possessive ? `${poss(nameOf(loc.harbor))} harbor` : nameOf(loc.harbor);
}

function tileText(tile: TileContainers): string {
  return countsText(totals([...tile.factory, ...tile.harbor]));
}

const LOT_NAMES = ["I", "II", "III"] as const;

export function lotName(lot: number): string {
  return LOT_NAMES[lot] ?? String(lot + 1);
}

/** "Marlow's", or "your" for the viewer. */
export function poss(name: string): string {
  return name === "You" ? "your" : `${name}'s`;
}

function verb(name: string, you: string, other: string): string {
  return name === "You" ? you : other;
}

export function describeEvent(event: GameEvent, nameOf: NameOf, me: PlayerId): LogLine | null {
  const line = (icon: LogIcon, text: string, about: PlayerId[], major = false): LogLine => ({
    icon,
    text: text.charAt(0).toUpperCase() + text.slice(1),
    mine: about.includes(me),
    major,
  });
  const n = nameOf;
  /** A name in object position: "you" for the viewer, not "You". */
  const o = (p: PlayerId) => (p === me ? "you" : nameOf(p));
  /** Names joined with "and", the viewer first and lower-case elsewhere. */
  const list = (ps: readonly PlayerId[]) =>
    [...ps]
      .sort((a, b) => (a === me ? -1 : b === me ? 1 : 0))
      .map((p, i) => (i === 0 ? n(p) : o(p)))
      .join(" and ");
  /**
   * Loans taken with a sealed bid, named again by the reveal (they were public at once, as their
   * own `loanTaken` line; owner decision 2026-11-18).
   */
  const withLoans = (loans: number | undefined) =>
    loans ? ` with ${loans === 1 ? "a $10 loan" : `${loans} loans`}` : "";
  switch (event.type) {
    case "decisionOpened":
    case "decisionResolved":
      return null;
    case "turnStarted":
      return line(
        "turn",
        `${n(event.player)} ${verb(n(event.player), "begin", "begins")} a turn.`,
        [event.player],
        true,
      );
    case "turnEnded":
      return null;
    case "built":
      return event.building === "factory"
        ? line("build", `${n(event.player)} built a ${event.color} factory for $${event.cost}.`, [
            event.player,
          ])
        : line("build", `${n(event.player)} built a warehouse for $${event.cost}.`, [event.player]);
    case "wagePaid":
      return line("money", `${n(event.from)} paid $${event.amount} union wage to ${o(event.to)}.`, [
        event.from,
        event.to,
      ]);
    case "produced":
      return event.colors.length === 0
        ? line("produce", `${n(event.player)} produced nothing (no room or no supply).`, [
            event.player,
          ])
        : line("produce", `${n(event.player)} produced ${colorsText(event.colors)}.`, [
            event.player,
          ]);
    case "factoryPurchased":
      return line(
        "buy",
        `${n(event.buyer)} bought ${countsText(totals(event.bought))} from ${poss(n(event.seller))} factory for $${event.price}.`,
        [event.buyer, event.seller],
      );
    case "harborPurchased":
      return line(
        "buy",
        `${n(event.buyer)} loaded ${countsText(totals(event.bought))} from ${poss(n(event.seller))} harbor for $${event.price}${event.anchor ? " on arrival" : ""}.`,
        [event.buyer, event.seller],
      );
    case "repriced":
      return line("build", `${n(event.player)} repriced the ${event.district} district.`, [
        event.player,
      ]);
    case "sailed":
      return line("sail", `${n(event.player)} sailed to ${placeText(event.to, n)}.`, [
        event.player,
      ]);
    case "loaded":
      return line(
        "sail",
        `${n(event.player)} loaded ${countsText(event.containers)} from the holding area.`,
        [event.player],
      );
    case "loanTaken":
      return line(
        "loan",
        `${n(event.player)} took ${event.count === 1 ? "a $10 loan" : `${event.count} loans ($${event.count * 10})`}${event.forced ? " to cover interest" : ""}.`,
        [event.player],
      );
    case "loanRepaid":
      return line(
        "loan",
        `${n(event.player)} repaid ${event.count === 1 ? "a loan" : `${event.count} loans`}.`,
        [event.player],
      );
    case "interestPaid":
      return line("loan", `${n(event.player)} paid $${event.amount} loan interest to the Bank.`, [
        event.player,
      ]);
    case "defaulted":
      return line(
        "warning",
        `${n(event.player)} could not pay $${event.unpaid} interest and defaulted.`,
        [event.player],
        true,
      );
    case "containersSeized":
      return line(
        "warning",
        `The Bank seized ${countsText(
          event.containers.reduce(
            (acc, c) => {
              acc[c.color] += 1;
              return acc;
            },
            { red: 0, yellow: 0, green: 0, blue: 0, white: 0 } as ColorCounts,
          ),
        )} from ${o(event.player)} (chosen by ${o(event.decidedBy)}).`,
        [event.player, event.decidedBy],
      );
    case "interestForgiven":
      return line(
        "loan",
        `${poss(n(event.player))} $${event.amount} unpaid interest was forgiven.`,
        [event.player],
      );
    case "auctionStarted":
      return event.auction.lotKind === "container"
        ? line(
            "bank",
            `${n(event.player)} called the Bank: $${event.auction.cash} on container lot ${lotName(event.auction.lot)}.`,
            [event.player],
          )
        : line(
            "bank",
            `${n(event.player)} called the Bank: ${tileText(event.auction.containers)} on cash lot ${lotName(event.auction.lot)}.`,
            [event.player],
          );
    case "outbid":
      return event.auction.lotKind === "container"
        ? line(
            "bank",
            `${n(event.player)} outbid ${o(event.previous.holder)} with $${event.auction.cash} on container lot ${lotName(event.auction.lot)}.`,
            [event.player, event.previous.holder],
          )
        : line(
            "bank",
            `${n(event.player)} outbid ${o(event.previous.holder)} with ${tileText(event.auction.containers)} on cash lot ${lotName(event.auction.lot)}.`,
            [event.player, event.previous.holder],
          );
    case "returnPlaced":
      return line("bank", `${n(event.player)} put the returned containers back in their lots.`, [
        event.player,
      ]);
    case "auctionWon":
      return event.lotKind === "container"
        ? line(
            "bank",
            `${n(event.player)} won Bank lot ${lotName(event.lot)} for $${event.bid}: ${countsText(event.won)} to the holding area.`,
            [event.player],
            true,
          )
        : line(
            "bank",
            `${n(event.player)} won Bank cash lot ${lotName(event.lot)}: $${event.won} for ${containers(event.paid.length)}.`,
            [event.player],
            true,
          );
    case "deliveryStarted":
      return line(
        "auction",
        `${n(event.seller)} arrived at Container Island with ${countsText(event.cargo)}. Sealed bids, please.`,
        [event.seller],
        true,
      );
    case "bidPlaced":
      return line("auction", `${n(event.player)} sealed a bid.`, [event.player]);
    case "runoffBidPlaced":
      return line("auction", `${n(event.player)} sealed a runoff bid.`, [event.player]);
    case "bidEscrowed":
      return line(
        "auction",
        `Your ${event.round === "runoff" ? "runoff " : ""}bid of $${event.amount} is sealed in escrow.`,
        [event.player],
      );
    case "bidsRevealed":
      return line(
        "auction",
        `Bids revealed: ${event.bids.map((b) => `${o(b.player)} $${b.amount}${withLoans(b.loans)}`).join(", ")}.`,
        event.bids.map((b) => b.player),
        true,
      );
    case "runoffStarted":
      return line("auction", `Tie! ${list(event.players)} go to a runoff.`, event.players, true);
    case "runoffRevealed":
      return line(
        "auction",
        `Runoff: ${event.bids.map((b) => `${o(b.player)} +$${b.amount}${withLoans(b.loans)} (total $${b.total})`).join(", ")}.`,
        event.bids.map((b) => b.player),
        true,
      );
    case "deliverySettled":
      return event.action === "accept"
        ? line(
            "deliver",
            `${n(event.seller)} sold ${containers(sumCounts(event.containers))} to ${o(event.winner)} for $${event.price} and got a $${event.subsidy} subsidy.`,
            [event.seller, event.winner],
            true,
          )
        : line(
            "deliver",
            `${n(event.seller)} bought out the auction for $${event.price}, keeping ${containers(sumCounts(event.containers))}.`,
            [event.seller],
            true,
          );
    case "gameEndTriggered":
      return line(
        "end",
        `The supply ran out of ${event.emptyColors.join(" and ")}: this is the last turn.`,
        [event.player],
        true,
      );
    case "gameFinished":
      return line(
        "end",
        event.reason === "deadEconomy"
          ? "No one can act any more, so the game is over. Final scoring!"
          : event.reason === "idleSeats"
            ? `${list(event.idle ?? [])} stopped taking turns, and no one else can act any more, so the game is over. Final scoring!`
            : "The game is over. Final scoring!",
        event.reason === "idleSeats" ? (event.idle ?? []) : [],
        true,
      );
  }
}
