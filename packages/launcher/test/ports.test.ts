import { createServer, type Server } from "node:net";
import { afterEach, expect, it } from "vitest";
import { choosePort, probePort } from "../src/ports.js";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

function occupy(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    servers.push(s);
    s.once("error", reject);
    s.listen({ port, host: "127.0.0.1" }, () => {
      const a = s.address();
      resolve(typeof a === "object" && a ? a.port : -1);
    });
  });
}

it("probes and picks free ports, falling forward only when allowed", async () => {
  const any = await choosePort(0, false);
  expect(any).toBeGreaterThan(0);
  const busy = await occupy(0);
  expect(await probePort(busy)).toBeNull();
  await expect(choosePort(busy, false)).rejects.toThrow(/in use/);
  const next = await choosePort(busy, true);
  expect(next).toBeGreaterThan(busy);
  expect(next).toBeLessThanOrEqual(busy + 20);
});
