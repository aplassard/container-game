// Property: every choice the UI's builders can construct from a decision's `moves` is accepted by
// the engine's `validate`, over random games played through the LocalClient; and a player that
// only uses the builders (the demo bot, src/local/bot.ts) finishes whole games.

import type { Choice } from "@container/engine";
import { describe, expect, it } from "vitest";
import { defaultFor } from "../src/game/choices.js";
import { LocalClient } from "../src/local/local-client.js";
import { Rng } from "../src/local/rng.js";
import { sampleChoices } from "./sampler.js";

describe("choice builders", () => {
  it("only build choices the engine accepts (random games, every decision kind)", () => {
    const kinds = new Map<string, number>();
    let checked = 0;
    for (const [seed, players] of [
      [101, 3],
      [102, 4],
      [103, 5],
      [104, 3],
      [105, 4],
      [106, 5],
    ] as const) {
      const client = new LocalClient({ seed, players, botDelayMs: 0, autoplayHuman: true });
      client.close();
      const rng = new Rng(seed);
      for (let step = 0; step < 2500 && !client.finished; step++) {
        const random: { id: number; choice: Choice }[] = [];
        for (let seat = 0; seat < players; seat++) {
          const view = client.viewOf(seat);
          for (const d of view.decisions) {
            // The auto-pass default is always buildable and legal too.
            const auto = defaultFor(d);
            if (!auto.ok) throw new Error(`${d.kind}: no auto-pass choice: ${auto.reason}`);
            // Auto-pass sends exactly what a missed deadline would apply.
            if (d.kind !== "turn") expect(auto.choice).toEqual(d.moves.default);
            const built = [...sampleChoices(view, d, rng), auto];
            let okCount = 0;
            for (const b of built) {
              if (!b.ok) continue;
              okCount += 1;
              checked += 1;
              random.push({ id: d.id, choice: b.choice as Choice });
              const v = client.check(d.id, b.choice as Choice);
              if (!v.ok) {
                throw new Error(
                  `${d.kind}: built ${JSON.stringify(b.choice)} rejected: ${v.reason}`,
                );
              }
            }
            expect(okCount, `${d.kind} has a buildable choice`).toBeGreaterThan(0);
            kinds.set(d.kind, (kinds.get(d.kind) ?? 0) + okCount);
          }
        }
        // Mostly the bot; often a random built choice, to reach rare decisions (container bids,
        // outbids, defaults and seizures).
        const pick = random[rng.int(random.length)];
        if (pick && rng.chance(40)) client.force(pick.id, pick.choice);
        else if (!client.step()) break;
      }
    }
    expect(checked).toBeGreaterThan(5000);
    for (const kind of [
      "turn",
      "deliveryBid",
      "sellerDecision",
      "returnPlacement",
      "bankPlacement",
    ])
      expect(kinds.get(kind), kind).toBeGreaterThan(0);
    console.info(
      `built choices validated: ${checked} ${JSON.stringify(Object.fromEntries(kinds))}`,
    );
  });

  it("auto-pass a tied seller decision with the engine's own default", () => {
    // Every bid is $1 and every runoff bid $0, so the seller decides between tied finalists.
    let tied = 0;
    for (const seed of [11, 12, 13, 14, 15]) {
      const client = new LocalClient({ seed, players: 4, botDelayMs: 0, autoplayHuman: true });
      client.close();
      for (let step = 0; step < 3000 && !client.finished && tied < 3; step++) {
        let forced = false;
        for (let seat = 0; seat < 4 && !forced; seat++) {
          for (const d of client.viewOf(seat).decisions) {
            if (d.kind === "deliveryBid" || d.kind === "runoffBid") {
              const amount = d.kind === "deliveryBid" && d.moves.cash >= 1 ? 1 : 0;
              client.force(d.id, { kind: d.kind, amount });
              forced = true;
              break;
            }
            if (d.kind === "sellerDecision" && d.moves.finalists.length > 1) {
              tied += 1;
              const auto = defaultFor(d);
              expect(auto.ok).toBe(true);
              expect(auto.ok && auto.choice).toEqual(d.moves.default);
            }
          }
        }
        if (!forced && !client.step()) break;
      }
    }
    expect(tied, "tied seller decisions met").toBeGreaterThan(0);
  });

  it("let a builder-only player finish whole games at every player count and length", () => {
    for (const length of ["short", "standard", "extended"] as const) {
      for (const players of [3, 4, 5] as const) {
        const client = new LocalClient({
          seed: 7 * players,
          players,
          length,
          botDelayMs: 0,
          autoplayHuman: true,
        });
        client.close();
        let steps = 0;
        while (!client.finished && steps < 10_000 && client.step()) steps++;
        expect(client.finished, `${length} ${players}p`).toBe(true);
      }
    }
  });
});
