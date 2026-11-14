// Three agent loops (in-process, faux scripted model, each with its own Pi Durable SQLite file)
// play a whole 3-seat game against the real engine behind the stub API.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StubServer } from "../src/testing/stub-server.js";
import { startAgent, tempDir } from "./helpers.js";

describe("full game", () => {
  it("three faux agents play a 3-seat game to finished", async () => {
    const stub = new StubServer({
      config: { players: 3, length: "short", seed: 11 },
      agentSeats: [0, 1, 2],
      deadlineMs: 20_000,
    });
    await stub.start();
    const dir = tempDir();
    const agents = await Promise.all(
      [0, 1, 2].map((seat) =>
        startAgent({
          url: stub.url,
          token: stub.tokens[seat] ?? "",
          dbPath: join(dir, `a${seat}.sqlite`),
          seed: seat + 1,
        }),
      ),
    );
    const controller = new AbortController();
    try {
      const results = await Promise.all(agents.map((a) => a.run(controller.signal)));
      expect(results).toEqual(["finished", "finished", "finished"]);
      expect(stub.state.phase).toBe("finished");
      // Every decision was resolved by its owner exactly once, none by timeout.
      const accepted = stub.submissions.filter((s) => s.status === "accepted");
      const ids = accepted.map((s) => s.decisionId);
      expect(new Set(ids).size).toBe(ids.length);
      expect([...stub.resolutions.values()].filter((r) => r.by === "timeout")).toEqual([]);
      expect(
        stub.submissions.filter((s) => s.status === "not_owner" || s.status === "rejected"),
      ).toEqual([]);
      const records = agents.flatMap((a) => a.loop.records);
      expect(records.filter((r) => r.by === "fallback")).toEqual([]);
      expect(records.filter((r) => r.by === "model").length).toBeGreaterThan(50);
    } finally {
      controller.abort();
      await Promise.all(agents.map((a) => a.close()));
      await stub.stop();
    }
  }, 60_000);
});
