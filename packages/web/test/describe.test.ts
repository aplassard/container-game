import type { GameEvent } from "@container/engine";
import { describe, expect, it } from "vitest";
import { describeEvent } from "../src/game/describe.js";
import { LocalClient } from "../src/local/local-client.js";
import { flightsFor } from "../src/ui/flights.js";
import {
  berthCenter,
  harborSlot,
  MAP_H,
  MAP_W,
  overlaps,
  type Rect,
  shipSlot,
  slotAt,
  slotRect,
} from "../src/ui/geometry.js";

const names = ["You", "Marlow", "Odessa", "Kestrel", "Bramble"];
const nameOf = (p: number) => names[p] ?? "?";

async function fullGame(seed: number, players: 3 | 4 | 5) {
  const client = new LocalClient({ seed, players, botDelayMs: 0, autoplayHuman: true });
  client.close();
  for (let i = 0; i < 6000 && client.step(); i++);
  return { client, page: await client.getEvents(0, 0) };
}

describe("event log text", () => {
  it("describes every event of whole games in plain words", async () => {
    const seen = new Set<string>();
    for (const [seed, players] of [
      [1, 3],
      [2, 4],
      [3, 5],
    ] as const) {
      const { page } = await fullGame(seed, players);
      for (const e of page.events) {
        seen.add(e.type);
        const line = describeEvent(e, nameOf, 0);
        if (
          e.type === "decisionOpened" ||
          e.type === "decisionResolved" ||
          e.type === "turnEnded"
        ) {
          expect(line).toBeNull();
          continue;
        }
        expect(line, e.type).not.toBeNull();
        expect(line?.text).not.toMatch(/undefined|NaN|\[object/);
        expect(line?.text).toMatch(/^[A-Z]/);
      }
    }
    expect(seen.has("gameFinished")).toBe(true);
    expect(seen.has("deliverySettled")).toBe(true);
  });

  it("tells a loan taken with a sealed bid at once, like any loan (R-AUC-7, 2026-11-18)", () => {
    const e: GameEvent = {
      type: "loanTaken",
      player: 1,
      count: 1,
      forced: false,
      visibility: { to: "all" },
    };
    expect(describeEvent(e, nameOf, 0)?.text).toBe("Marlow took a $10 loan.");
  });

  it("names the loans taken with a sealed bid again when the bids are revealed", () => {
    const e: GameEvent = {
      type: "bidsRevealed",
      seller: 2,
      bids: [
        { player: 0, amount: 4, loans: 0 },
        { player: 1, amount: 25, loans: 2 },
      ],
      visibility: { to: "all" },
    };
    expect(describeEvent(e, nameOf, 0)?.text).toBe(
      "Bids revealed: you $4, Marlow $25 with 2 loans.",
    );
  });

  it("says why the game ended", () => {
    const scores = { players: [], ranking: [], winners: [] };
    const finished = (reason: "supplyExhausted" | "deadEconomy") =>
      describeEvent({ type: "gameFinished", reason, scores, visibility: { to: "all" } }, nameOf, 0)
        ?.text;
    expect(finished("supplyExhausted")).toBe("The game is over. Final scoring!");
    expect(finished("deadEconomy")).toBe(
      "No one can act any more, so the game is over. Final scoring!",
    );
    const idle = (players: number[], me: number) =>
      describeEvent(
        {
          type: "gameFinished",
          reason: "idleSeats",
          idle: players,
          scores,
          visibility: { to: "all" },
        },
        nameOf,
        me,
      )?.text;
    expect(idle([1], 0)).toBe(
      "Marlow stopped taking turns, and no one else can act any more, so the game is over. Final scoring!",
    );
    expect(idle([1, 2], 0)).toMatch(/^Marlow and Odessa stopped taking turns, /);
    expect(idle([0], 0)).toMatch(/^You stopped taking turns, /);
  });

  it("says 'your' rather than \"You's\"", () => {
    const e: GameEvent = {
      type: "harborPurchased",
      buyer: 1,
      seller: 0,
      bought: [
        { red: 1, yellow: 0, green: 0, blue: 0, white: 0 },
        { red: 0, yellow: 0, green: 0, blue: 0, white: 0 },
        { red: 0, yellow: 0, green: 0, blue: 0, white: 0 },
        { red: 0, yellow: 0, green: 0, blue: 0, white: 0 },
        { red: 0, yellow: 0, green: 0, blue: 0, white: 0 },
      ],
      price: 2,
      anchor: true,
      visibility: { to: "all" },
    };
    expect(describeEvent(e, nameOf, 0)?.text).toBe(
      "Marlow loaded 1 red from your harbor for $2 on arrival.",
    );
  });
});

describe("animation flights", () => {
  it("send each moved container from its old place to its new one", async () => {
    const { page } = await fullGame(4, 3);
    const flights = flightsFor(page.events.slice(0, 200));
    expect(flights.length).toBeGreaterThan(0);
    for (const f of flights) {
      expect(f.from).toMatch(/^(supply|factory|harbor|ship|holding|island|bank-c|bank-cash):/);
      expect(f.to).toMatch(/^(factory|harbor|ship|holding|island|bank-c|bank-cash):/);
    }
  });
});

describe("sea map geometry", () => {
  it("never puts two ships on the same spot", async () => {
    for (const players of [3, 4, 5] as const) {
      const client = new LocalClient({
        seed: players,
        players,
        botDelayMs: 0,
        autoplayHuman: true,
      });
      client.close();
      for (let i = 0; i < 300 && client.step(); i++) {
        const { view } = await client.getState();
        const rects = view.players.map((p) => slotRect(shipSlot(view.players, p.id)));
        for (let a = 0; a < rects.length; a++) {
          for (let b = a + 1; b < rects.length; b++) {
            const ra = rects[a];
            const rb = rects[b];
            if (!ra || !rb) continue;
            expect(overlaps(ra, rb)).toBe(false);
          }
        }
      }
    }
    expect(berthCenter(0, 3)).toBeLessThan(berthCenter(2, 3));
  });
});

describe("ship slots", () => {
  it("never overlap between different places, for 3, 4 and 5 players", () => {
    for (const n of [3, 4, 5]) {
      const places: { name: string; rect: Rect }[] = [];
      for (let i = 0; i < n; i++) {
        places.push({ name: "ocean", rect: slotRect(slotAt("ocean", 0, i)) });
        places.push({ name: "island", rect: slotRect(slotAt("island", i, i)) });
        places.push({ name: "bank", rect: slotRect(slotAt("bank", i, i)) });
      }
      for (let h = 0; h < n; h++) {
        // At most n - 1 ships can visit a harbor (its owner never sails to it).
        for (let count = 1; count < n; count++) {
          for (let idx = 0; idx < count; idx++) {
            places.push({ name: `harbor-${h}`, rect: slotRect(harborSlot(h, idx, count, n)) });
          }
        }
      }
      for (const a of places) {
        // Inside the map.
        expect(a.rect.x0).toBeGreaterThanOrEqual(0);
        expect(a.rect.x1).toBeLessThanOrEqual(MAP_W);
        expect(a.rect.y1).toBeLessThanOrEqual(MAP_H);
        for (const b of places) {
          if (a.name !== b.name && overlaps(a.rect, b.rect)) {
            throw new Error(`${n} players: ${a.name} overlaps ${b.name}`);
          }
        }
      }
      // The same place never stacks two ships on one spot either.
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          expect(overlaps(slotRect(slotAt("island", i, i)), slotRect(slotAt("island", j, j)))).toBe(
            false,
          );
          expect(overlaps(slotRect(slotAt("bank", i, i)), slotRect(slotAt("bank", j, j)))).toBe(
            false,
          );
          expect(overlaps(slotRect(slotAt("ocean", 0, i)), slotRect(slotAt("ocean", 0, j)))).toBe(
            false,
          );
        }
      }
    }
  });
});
