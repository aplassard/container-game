// A scripted player over the options layer: a weighted random pick of a menu option with simple
// parameters. It is the "model" of faux mode (CI, the launcher's fake agents, e2e tests) and the
// driver of the options-layer property tests. Deterministic for a given seed.

import type { Choice, OwnDecision, PlayerView } from "@container/engine";
import type { Menu, MenuOption, Params } from "./options.js";

/** mulberry32: a small deterministic PRNG. */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
}

export interface Pick {
  option: string;
  params: Params;
}

function weightOf(id: string, view: PlayerView, decision: OwnDecision): number {
  if (decision.kind !== "turn") return id === "buyout" ? 0.3 : 1;
  const actionsLeft = decision.moves.actionsLeft;
  if (id === "end") return actionsLeft === 0 ? 5 : 0.3;
  if (id === "deliver") return 12;
  if (id.startsWith("produce")) return 8;
  if (id.startsWith("buy-P") || id === "harbor-buy" || /^sail-P\d+-buy$/.test(id)) return 6;
  if (id === "sail-ocean") {
    const me = view.players[view.you.player];
    const cargo = me ? Object.values(me.ship.cargo).reduce((a, b) => a + b, 0) : 0;
    return cargo > 0 ? 8 : 2;
  }
  if (id.startsWith("factory-") || id === "warehouse") return 2;
  if (id === "load-bank") return 8;
  if (id === "sail-bank") return 1.5;
  if (id.startsWith("bank-")) return 0.6;
  if (id.startsWith("sail-P")) return 0.5;
  if (id.startsWith("reprice")) return 0.3;
  if (id === "repay") return 0.5;
  if (id === "loan") return 0.05;
  return 1;
}

function paramsFor(id: string, decision: OwnDecision, rng: Rng): Params {
  if (decision.kind === "deliveryBid" || decision.kind === "runoffBid") {
    // Bid from cash in hand only (no loans), so random games stay solvent.
    const max = Math.min(decision.moves.cash, decision.moves.maxAmount);
    return id === "bid" ? { amount: rng.int(0, Math.max(0, max)) } : {};
  }
  if (id.startsWith("produce") && rng.next() < 0.3) return { price: rng.int(1, 4) };
  if (id.startsWith("buy-P") && rng.next() < 0.3) return { resale: rng.int(2, 6) };
  if (id.startsWith("reprice-factory")) return { price: rng.int(1, 4) };
  if (id.startsWith("reprice-harbor")) return { price: rng.int(2, 6) };
  return {};
}

/** Whether the option's default expansion borrows: the scripted player avoids debt. */
function borrows(option: MenuOption): boolean {
  const expanded = option.expand({});
  if (!expanded.ok) return true;
  const choice: Choice = expanded.choice;
  if ("loans" in choice && (choice.loans ?? 0) > 0) return true;
  return choice.kind === "sail" && "purchase" in choice && (choice.purchase?.loans ?? 0) > 0;
}

/** A weighted random pick from `menu`. */
export function scriptedPick(view: PlayerView, decision: OwnDecision, menu: Menu, rng: Rng): Pick {
  const weights = menu.options.map((o) => weightOf(o.id, view, decision) * (borrows(o) ? 0.02 : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng.next() * total;
  let index = 0;
  for (; index < weights.length - 1; index++) {
    roll -= weights[index] ?? 0;
    if (roll < 0) break;
  }
  const option = menu.options[index] ?? menu.options[0];
  const id = option?.id ?? "end";
  return { option: id, params: paramsFor(id, decision, rng) };
}
