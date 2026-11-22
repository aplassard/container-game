// What the model reads: a fixed system section (a short rules and strategy summary in our own
// words, plus the agent's secret scoring card), and per decision one compact user message (the
// view, recent public events, the options menu). Kept small: measured requests are about 1.4k-2.2k
// input tokens (3 players; more with 5) and about 50 output tokens.

import {
  COLORS,
  type ColorCounts,
  FACTORY_LOT_PRICES,
  HARBOR_LOT_PRICES,
  type PlayerView,
  type PublicPlayer,
  type ScoringCard,
  type ShipLocation,
} from "@container/engine";
import type { ServerEvent } from "./api.js";
import { LOT_NAMES, type Menu } from "./options.js";

export const RULES_SUMMARY = `You play the board game Container against other players. Win by having the most money at the end.

Your turn: up to 2 actions, then end the turn (unused actions are lost). The same action may be taken twice, except Produce and Call Bank (once per turn each). Taking or repaying loans is free.
- Produce: pay a $1 wage to the player on your right; each of your factories makes 1 container of its colour (as many as your free factory storage allows) into your factory district, where you set its sale price ($1-$4).
- Factory Purchase: buy containers from an opponent's factory district at their prices (paid to them) into your harbor district (storage: 1 per warehouse) and price them for resale ($2-$6).
- Sail: ships move between the open sea and one place (an opponent's harbor, the Off-Shore Bank, or Container Island); going anywhere means sailing to the sea first. Arriving at a harbor you may buy there at once (free); later a Harbor Purchase action buys there too. A ship holds 5 containers. Nobody may buy their own containers.
- Delivery: sailing a loaded ship to Container Island auctions all its cargo. Each opponent makes one sealed bid before the round closes at a fixed time, the same for every bidder (nobody sees who has bid; all bids open together at that time, never earlier, even when everyone has bid; a missing bid counts as $0; but a loan taken with a bid is public at once); if the highest bids tie, the tied bidders each add one sealed runoff bid, closing the same way, and if still tied you pick among them. You then accept the best bid (you get the bid PLUS the same amount again from the bank; the cargo goes to the winner's island) or buy the cargo yourself by paying that amount to the Bank. Accepting is usually best. Delivering ends your turn.
- Build: you start with 1 factory and 1 warehouse. More factories cost $6, $9, $12 (at most 4, all different colours; each adds 2 factory storage); more warehouses cost $4, $5, $6, $7 (at most 5).
- Call Bank: auction one Off-Shore Bank lot: bid cash on a lot of containers, or bid your own factory/harbor containers on a lot of cash. Others may outbid you (by at least 1); if your bid still stands at the start of your next turn you win it (no Call Bank in that turn). Won containers wait in your holding area until your ship loads them at the Bank.
- Reprice: rearrange the prices of one of your districts.
Loans: $10 each, at most 2; $1 interest per loan at each of your turn starts; each loan still held at the end costs $11.

The game ends after the turn in which the supply runs out of a second colour. Final score = cash + island containers valued by your SECRET scoring card + $3 per container on your ship or in your holding area + $2 per container in your harbor - $11 per loan. Before the island is scored, all containers of the colour you have most of are discarded (if several colours tie and your "10/5" colour is one of them, it is the one discarded). The "10/5" colour scores $10 each only if your island held all five colours before that discard, else $5.

Strategy: keep producing and selling; buy cheap, resell higher; deliver full ships; bid on cargo holding colours valuable on YOUR card, up to about their card value; price factory goods so others buy them ($2-$3 is typical). When buying, use take to choose colours that suit your card. Do not waste turns: prefer real actions over ending early.

Answer by calling the tool choose exactly once with an option id from the list (and params only if you want to change a default). Never invent options.`;

export function cardText(card: ScoringCard): string {
  return `Your secret scoring card (per island container): ${card.ten} $10, ${card.twoValue} $10 if your island has all 5 colours else $5, ${card.six} $6, ${card.four} $4, ${card.two} $2. Favour bidding on and delivering ${card.ten} and ${card.twoValue}; ${card.two} is worth little to you.`;
}

export function systemPrompt(card: ScoringCard | undefined): string {
  return card ? `${RULES_SUMMARY}\n\n${cardText(card)}` : RULES_SUMMARY;
}

function counts(c: ColorCounts): string {
  const parts = COLORS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${k}`);
  return parts.length > 0 ? parts.join(", ") : "-";
}

function lots(lotsList: readonly ColorCounts[], prices: readonly number[]): string {
  const parts = lotsList
    .map((lot, i) => (Object.values(lot).some((n) => n > 0) ? `$${prices[i]}: ${counts(lot)}` : ""))
    .filter((s) => s !== "");
  return parts.length > 0 ? parts.join("; ") : "-";
}

function where(location: ShipLocation): string {
  if (typeof location === "object") return `at P${location.harbor}'s harbor`;
  return { ocean: "in the ocean", island: "at Container Island", bank: "at the Off-Shore Bank" }[
    location
  ];
}

function playerLine(p: PublicPlayer, me: boolean): string {
  return [
    `P${p.id}${me ? " (you)" : ""}: factories ${p.factories.join(",") || "-"}; warehouses ${p.warehouses}`,
    `factory [${lots(p.factoryLots, FACTORY_LOT_PRICES)}] (storage ${p.factoryStorage})`,
    `harbor [${lots(p.harborLots, HARBOR_LOT_PRICES)}] (storage ${p.harborStorage})`,
    `ship ${where(p.ship.location)} cargo ${counts(p.ship.cargo)}`,
    `holding ${counts(p.holdingArea)}; island ${counts(p.scoringArea)}; loans ${p.loans}`,
  ].join(" | ");
}

/** One public event in a few words, or null for bookkeeping events. */
export function eventText(e: ServerEvent, you: number): string | null {
  const who = (p: number): string => (p === you ? "you" : `P${p}`);
  switch (e.type) {
    case "built":
      return `${who(e.player)} built a ${e.building === "factory" ? `${e.color} factory` : "warehouse"} ($${e.cost})`;
    case "produced":
      return `${who(e.player)} produced ${e.colors.join(",") || "nothing"}`;
    case "factoryPurchased":
      return `${who(e.buyer)} bought ${counts(totals(e.bought))} from ${who(e.seller)}'s factory for $${e.price}`;
    case "harborPurchased":
      return `${who(e.buyer)} bought ${counts(totals(e.bought))} from ${who(e.seller)}'s harbor for $${e.price}`;
    case "sailed":
      return `${who(e.player)} sailed ${where(e.to).replace(/^(in|at) /, "to ")}`;
    case "loanTaken":
      return `${who(e.player)} took ${e.count} loan(s)${e.forced ? " (forced)" : ""}`;
    case "loanRepaid":
      return `${who(e.player)} repaid ${e.count} loan(s)`;
    case "auctionStarted":
    case "outbid":
      return `${who(e.player)} bid at the Bank on ${e.auction.lotKind} lot ${LOT_NAMES[e.auction.lot]}`;
    case "auctionWon":
      return `${who(e.player)} won Bank ${e.lotKind} lot ${LOT_NAMES[e.lot]}`;
    case "deliveryStarted":
      return `${who(e.seller)} is auctioning ${counts(e.cargo)} at the Island`;
    case "bidsRevealed":
      return `bids for ${who(e.seller)}'s cargo: ${e.bids.map((b) => `${who(b.player)} $${b.amount}${b.loans ? ` (${b.loans} loan(s) taken with it)` : ""}`).join(", ")}`;
    case "runoffRevealed":
      return `runoff: ${e.bids.map((b) => `${who(b.player)} +$${b.amount}${b.loans ? ` (${b.loans} loan(s) taken with it)` : ""}`).join(", ")}`;
    case "deliverySettled":
      return e.action === "accept"
        ? `${who(e.seller)} sold ${counts(e.containers)} to ${who(e.winner)} for $${e.price}`
        : `${who(e.seller)} bought out own cargo for $${e.price}`;
    case "defaulted":
      return `${who(e.player)} defaulted on interest`;
    case "gameEndTriggered":
      return `the game will end after ${who(e.player)}'s turn (supply out of ${e.emptyColors.join(", ")})`;
    case "gameFinished":
      return e.reason === "deadEconomy"
        ? "the game is over: no one could act any more (no cash, every loan taken, nothing to sell)"
        : e.reason === "idleSeats"
          ? `the game is over: ${(e.idle ?? []).map(who).join(" and ")} stopped taking turns, and no one else could act any more`
          : "the game is over: the supply ran out";
    case "bidEscrowed":
      return `your ${e.round} bid of $${e.amount} is in escrow`;
    default:
      return null;
  }
}

function totals(l: readonly ColorCounts[]): ColorCounts {
  const t: ColorCounts = { red: 0, yellow: 0, green: 0, blue: 0, white: 0 };
  for (const lot of l) for (const c of COLORS) t[c] += lot[c];
  return t;
}

export interface DecisionPromptInput {
  view: PlayerView;
  menu: Menu;
  /** Seconds left before the agent falls back to the default; null if none. */
  secondsLeft: number | null;
  recentEvents: readonly ServerEvent[];
  /** Why a previous attempt failed, for a retry. */
  note?: string;
}

/** The per-decision user message. It starts with "Decision #<id>" (the faux model relies on it). */
export function decisionPrompt(input: DecisionPromptInput): string {
  const { view, menu } = input;
  const you = view.you.player;
  const lines: string[] = [];
  const turn = view.turn;
  lines.push(
    `Decision #${menu.decisionId} (${menu.kind}). You are P${you}. Turn of ${turn.activePlayer === you ? "you" : `P${turn.activePlayer}`}${turn.activePlayer === you ? `, ${2 - turn.actionsUsed} action(s) left` : ""}.${input.secondsLeft !== null ? ` Answer within ${input.secondsLeft}s.` : ""}`,
  );
  lines.push(`Your cash $${view.you.cash}.`);
  for (const p of view.players) lines.push(playerLine(p, p.id === you));
  lines.push(`Supply left: ${counts(view.supply.containers)}.`);
  const bank = view.bank;
  const bankLots = [0, 1, 2]
    .map(
      (i) =>
        `${LOT_NAMES[i]}: ${counts(bank.containerLots[i] as ColorCounts)} / $${bank.cashLots[i]}`,
    )
    .join("; ");
  const auctions = bank.auctions
    .map((a) =>
      a.lotKind === "container"
        ? `P${a.holder} holds container lot ${LOT_NAMES[a.lot]} with $${a.cash}`
        : `P${a.holder} holds cash lot ${LOT_NAMES[a.lot]} with ${Object.values(totals([...a.containers.factory, ...a.containers.harbor])).reduce((s, n) => s + n, 0)} containers`,
    )
    .join("; ");
  lines.push(
    `Off-Shore Bank lots (containers / cash): ${bankLots}.${auctions ? ` Auctions: ${auctions}.` : ""}`,
  );
  const d = view.delivery;
  if (d) {
    lines.push(
      `Delivery auction: P${d.seller} sells ${counts(d.cargo)} (${d.phase}${d.closesAt ? `, this sealed round closes at ${d.closesAt}` : ""}); bids ${d.bidders
        .map(
          (b) =>
            `P${b.player} ${b.bid === null ? (b.hasBid === null ? "hidden until the reveal" : b.hasBid ? "sealed" : "pending") : `$${b.bid}`}`,
        )
        .join(", ")}.`,
    );
  }
  const recent = input.recentEvents
    .map((e) => eventText(e, you))
    .filter((s): s is string => s !== null)
    .slice(-12);
  if (recent.length > 0) lines.push(`Recent: ${recent.join("; ")}.`);
  if (input.note) lines.push(`Note: ${input.note}`);
  lines.push("Options:");
  for (const o of input.menu.options)
    lines.push(`- ${o.id}: ${o.text}${o.params ? ` [params: ${o.params}]` : ""}`);
  lines.push('Call choose({"option": "<id>"}) now.');
  return lines.join("\n");
}
