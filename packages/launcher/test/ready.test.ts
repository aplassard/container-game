import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loggedListening, logOffset, serverReady } from "../src/ready.js";

let impostor: Server;
let port = 0;
const dir = mkdtempSync(join(tmpdir(), "launcher-ready-"));

beforeAll(async () => {
  // Another local process holding the port, answering health like a game server would.
  impostor = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((r) => impostor.listen({ port: 0, host: "127.0.0.1" }, r));
  const a = impostor.address();
  port = typeof a === "object" && a ? a.port : 0;
});
afterAll(async () => {
  await new Promise((r) => impostor.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const line = (o: object): string => `${JSON.stringify(o)}\n`;

it("does not trust a port that answers health while our server failed to bind", async () => {
  const log = join(dir, "server.log");
  // An earlier run of our server listened on this port; this run failed to bind.
  writeFileSync(log, line({ msg: "listening", port }));
  const offset = logOffset(log);
  appendFileSync(log, line({ level: "error", msg: "cannot start", error: "EADDRINUSE" }));
  const base = `http://127.0.0.1:${port}`;
  let running = true;
  const check = { base, port, logPath: log, offset, running: () => running };
  expect(await serverReady(check)).toBe(false);
  // Exited after the failed bind: not ready either.
  running = false;
  expect(await serverReady(check)).toBe(false);
  // A listening line for another port does not count.
  appendFileSync(log, line({ msg: "listening", port: port + 1 }));
  running = true;
  expect(await serverReady(check)).toBe(false);
  // Our run logged listening on the port and the port answers: ready.
  appendFileSync(log, "not json\n");
  appendFileSync(
    log,
    line({ time: "t", level: "info", msg: "listening", host: "127.0.0.1", port }),
  );
  expect(await serverReady(check)).toBe(true);
  running = false;
  expect(await serverReady(check)).toBe(false);
});

it("reads nothing from a missing log", () => {
  expect(logOffset(join(dir, "missing.log"))).toBe(0);
  expect(loggedListening(join(dir, "missing.log"), 0, 1)).toBe(false);
});
