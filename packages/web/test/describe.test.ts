import type { GameEvent } from "@container/engine";
import { describe, expect, it } from "vitest";
import { describeEvent } from "../src/game/describe.js";
import { LocalClient } from "../src/local/local-client.js";
import { flightsFor } from "../src/ui/flights.js";
import { berthCenter, shipPoint } from "../src/ui/geometry.js";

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
        const points = view.players.map((p) => shipPoint(view.players, p.id));
        for (let a = 0; a < points.length; a++) {
          for (let b = a + 1; b < points.length; b++) {
            const pa = points[a];
            const pb = points[b];
            if (!pa || !pb) continue;
            expect(Math.hypot(pa.x - pb.x, pa.y - pb.y)).toBeGreaterThan(35);
          }
        }
      }
    }
    expect(berthCenter(0, 3)).toBeLessThan(berthCenter(2, 3));
  });
});
