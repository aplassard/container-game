// What the model reads: a fixed system section (a short rules and strategy summary in our own
// words, plus the agent's secret scoring card), and per decision one compact user message (the
// view, recent public events, the options menu). Kept small: a decision costs a few hundred tokens.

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

How money is made:
- Produce (once per turn): pay a $1 wage to the player on your right; each of your factories makes 1 container of its colour into your factory district, where you set its sale price ($1-$4).
- Others buy your factory containers (Factory Purchase), paying you, and put them in their harbor for resale ($2-$6). Ships buy from harbors (Harbor Purchase), paying the harbor owner, max 5 cargo.
- Delivery: sail a loaded ship to Container Island. Every other player makes one sealed bid; you may accept the best bid (you get the bid PLUS the same again from the bank) or buy the cargo yourself by paying that amount. Accepting is usually best. The cargo goes to the winner's island area and is only worth points at the end.
- Off-Shore Bank: Call Bank auctions a Bank lot (containers for cash, or cash for your containers); if nobody outbids you, you win it at your next turn start. Won containers wait in your holding area until your ship loads them at the Bank.
- Nobody may buy their own containers. Ships move ocean <-> (a harbor, the Off-Shore Bank, or the Island); leaving any place means sailing to the ocean first.

Each turn: up to 2 actions (build, produce, buy, sail, reprice, call bank), plus free loans/repayments, then end. Unused actions are lost.
Building: factories (more colours to produce) and warehouses (more harbor storage) cost money; the first of each is free.
Loans: $10 each, max 2, $1 interest per loan every turn, and each unpaid loan costs $11 at the end. Avoid them unless the gain is clear.
The game ends when the supply runs out of two colours. Final score = cash + island containers valued by your SECRET scoring card (most numerous colour on your island is discarded first; the "10/5" colour scores $10 only if your island has all five colours) + $3 per container on ship/holding area + $2 per harbor container - loans.

Strategy: keep producing and selling; buy cheap, resell higher; deliver full ships; bid on cargo that holds colours valuable on YOUR card, up to about their card value; price factory goods so others buy them ($2-$3 is typical). Do not waste turns: prefer real actions over ending early.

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
      return `bids for ${who(e.seller)}'s cargo: ${e.bids.map((b) => `${who(b.player)} $${b.amount}`).join(", ")}`;
    case "runoffRevealed":
      return `runoff: ${e.bids.map((b) => `${who(b.player)} +$${b.amount}`).join(", ")}`;
    case "deliverySettled":
      return e.action === "accept"
        ? `${who(e.seller)} sold ${counts(e.containers)} to ${who(e.winner)} for $${e.price}`
        : `${who(e.seller)} bought out own cargo for $${e.price}`;
    case "defaulted":
      return `${who(e.player)} defaulted on interest`;
    case "gameEndTriggered":
      return `the game will end after ${who(e.player)}'s turn (supply out of ${e.emptyColors.join(", ")})`;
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
      `Delivery auction: P${d.seller} sells ${counts(d.cargo)} (${d.phase}); bids ${d.bidders
        .map(
          (b) => `P${b.player} ${b.bid === null ? (b.hasBid ? "sealed" : "pending") : `$${b.bid}`}`,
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
