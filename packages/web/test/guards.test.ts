// The builder guards that random games rarely reach: ship space on a harbor purchase, the load
// limit at the Bank, and the tie winner a seller must name.

import type { OwnDecision } from "@container/engine";
import { describe, expect, it } from "vitest";
import * as B from "../src/game/choices.js";
import { emptyCounts, emptyLots } from "../src/game/counts.js";
import { LocalClient } from "../src/local/local-client.js";

function find(pred: (d: OwnDecision) => boolean): OwnDecision {
  for (let seed = 1; seed < 40; seed++) {
    const client = new LocalClient({ seed, players: 4, botDelayMs: 0, autoplayHuman: true });
    client.close();
    for (let step = 0; step < 3000 && !client.finished; step++) {
      for (let seat = 0; seat < 4; seat++) {
        const d = client.viewOf(seat).decisions.find(pred);
        if (d) return structuredClone(d);
      }
      if (!client.step()) break;
    }
  }
  throw new Error("no such decision in the sampled games");
}

describe("builder guards", () => {
  it("refuses a harbor purchase beyond the room on the ship", () => {
    const d = find((x) => x.kind === "turn" && x.moves.harborPurchase !== null);
    if (d.kind !== "turn" || !d.moves.harborPurchase) throw new Error("unreachable");
    const offer = d.moves.harborPurchase.seller;
    const bought = emptyLots(5);
    const lot = offer.lots[0];
    if (!lot) throw new Error("empty offer");
    const color = (["red", "yellow", "green", "blue", "white"] as const).find(
      (c) => lot.containers[c] > 0,
    );
    if (!color) throw new Error("empty lot");
    const target = bought[lot.lot];
    if (target) target[color] = 1;
    expect(B.harborPurchase(d.moves, bought).ok).toBe(true);
    d.moves.harborPurchase.shipSpace = 0;
    expect(B.harborPurchase(d.moves, bought).ok).toBe(false);
  });

  it("refuses loading more than the Bank allows", () => {
    const d = find((x) => x.kind === "turn" && (x.moves.sail?.bank?.maxLoad ?? 0) > 0);
    if (d.kind !== "turn" || !d.moves.sail?.bank) throw new Error("unreachable");
    const load = emptyCounts();
    const h = d.moves.sail.bank.holdingArea;
    const color = (["red", "yellow", "green", "blue", "white"] as const).find((c) => h[c] > 0);
    if (!color) throw new Error("empty holding area");
    load[color] = 1;
    expect(B.sailBank(d.moves, load).ok).toBe(true);
    d.moves.sail.bank.maxLoad = 0;
    expect(B.sailBank(d.moves, load).ok).toBe(false);
  });

  it("makes the seller name the winner of a tie", () => {
    const d = find((x) => x.kind === "sellerDecision");
    if (d.kind !== "sellerDecision") throw new Error("unreachable");
    const winners = d.moves.accept.winners.length ? d.moves.accept.winners : d.moves.finalists;
    d.moves.accept = { ...d.moves.accept, winnerRequired: true, winners };
    expect(B.sellerAccept(d.moves, null).ok).toBe(false);
    expect(B.sellerAccept(d.moves, winners[0] ?? 0).ok).toBe(true);
  });
});
