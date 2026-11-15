import { describe, expect, it } from "vitest";
import { LocalClient } from "../src/local/local-client.js";

describe("demo bots", () => {
  it("finish whole games for 3, 4 and 5 players", () => {
    const results: string[] = [];
    for (const players of [3, 4, 5] as const) {
      for (let seed = 1; seed <= 4; seed++) {
        const client = new LocalClient({ seed, players, autoplayHuman: true, botDelayMs: 0 });
        client.close();
        let steps = 0;
        while (!client.finished && steps < 6000 && client.step()) steps++;
        results.push(
          `${players}p seed ${seed}: ${client.finished ? "finished" : "STUCK"} in ${steps}`,
        );
        expect(client.finished, results.join("\n")).toBe(true);
      }
    }
  });
});
