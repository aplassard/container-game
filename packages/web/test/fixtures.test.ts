import { describe, expect, it } from "vitest";
import { FIXTURES, type FixtureName, fixtureClient } from "../src/local/fixtures.js";

describe("demo fixtures", () => {
  it("each reaches its situation with the human seat handed back", async () => {
    for (const name of Object.keys(FIXTURES) as FixtureName[]) {
      const client = fixtureClient(name, 0);
      expect(client, name).not.toBeNull();
      if (!client) continue;
      client.close();
      expect(client.autoplaying).toBe(false);
      const s = await client.getState();
      if (name === "finished") {
        expect(s.view.phase).toBe("finished");
      } else {
        expect(s.decisions.map((d) => d.kind)).toContain(FIXTURES[name].kind);
      }
    }
  });
});
