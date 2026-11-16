// The server as a real process (dist/main.js, built by `npm run build`; skipped before a build),
// and real-time deadlines over HTTP.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/cli.js";
import { resolutionLogOf } from "../src/game-server.js";
import type { SeatState } from "../src/types.js";
import { setup, tokenFor } from "./helpers.js";

const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));
const ENGINE_DIST = fileURLToPath(new URL("../../engine/dist/index.js", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function gameDir(agentMs: number): string {
  const dir = mkdtempSync(join(tmpdir(), "container-proc-"));
  dirs.push(dir);
  writeFileSync(join(dir, "game.json"), JSON.stringify(setup({ deadlines: { agentMs } })));
  return dir;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("deadlines in real time", () => {
  it("silent agents time out and the game keeps moving", async () => {
    const dir = gameDir(30);
    const r = await start({
      gamePath: join(dir, "game.json"),
      dbPath: join(dir, "g.sqlite"),
      port: 0,
    });
    try {
      // Poll (under load the timer may lag), with a deadline of a few seconds.
      const until = Date.now() + 5000;
      while (resolutionLogOf(r.game).length <= 3 && Date.now() < until) await sleep(20);
      const log = resolutionLogOf(r.game);
      expect(log.length).toBeGreaterThan(3);
      expect(log.every((x) => x.by === "timeout")).toBe(true);
      const res = await fetch(`http://127.0.0.1:${r.port}/api/state`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      const st = (await res.json()) as SeatState;
      for (const d of st.decisions) expect(d.deadline).not.toBeNull();
    } finally {
      await r.close();
    }
  });
});

describe.skipIf(!existsSync(MAIN) || !existsSync(ENGINE_DIST))("dist/main.js", () => {
  it("serves, stops on SIGTERM with exit 0, restarts on the same database, and never prints secrets", async () => {
    const dir = gameDir(600_000);
    const args = ["--game", join(dir, "game.json"), "--db", join(dir, "g.sqlite"), "--port", "0"];
    const env = { ...process.env, OPENROUTER_API_KEY: "sk-should-never-be-read-123" };
    const run = async (): Promise<{
      output: string;
      port: number;
      stop: () => Promise<number>;
    }> => {
      const child = spawn(process.execPath, [MAIN, ...args, "--log-level", "debug"], { env });
      let output = "";
      child.stdout.on("data", (d: Buffer) => {
        output += d.toString();
      });
      child.stderr.on("data", (d: Buffer) => {
        output += d.toString();
      });
      const exited = new Promise<number>((done) => child.on("exit", (code) => done(code ?? -1)));
      for (let i = 0; i < 200 && !/"port":\d+/.test(output); i++) await sleep(20);
      const port = Number(/"port":(\d+)/.exec(output)?.[1]);
      return {
        get output() {
          return output;
        },
        port,
        stop: async () => {
          child.kill("SIGTERM");
          return exited;
        },
      };
    };
    const first = await run();
    const health = await fetch(`http://127.0.0.1:${first.port}/api/health`);
    expect(await health.json()).toEqual({ ok: true });
    const st = (await (
      await fetch(`http://127.0.0.1:${first.port}/api/state`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      })
    ).json()) as SeatState;
    const d = st.decisions[0];
    expect(d).toBeDefined();
    const submit = () =>
      fetch(`http://127.0.0.1:${second?.port ?? first.port}/api/decisions/${d?.id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}`, "Content-Type": "application/json" },
        body: JSON.stringify({ choice: { kind: "endTurn" } }),
      }).then((r) => r.json());
    let second: Awaited<ReturnType<typeof run>> | null = null;
    expect(await submit()).toMatchObject({ status: "accepted" });
    expect(await first.stop()).toBe(0);
    second = await run();
    expect(await submit()).toEqual({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "player" },
    });
    expect(await second.stop()).toBe(0);
    const out = first.output + second.output;
    expect(out).not.toContain("ExperimentalWarning");
    expect(out).not.toContain(tokenFor(0));
    expect(out).not.toContain("sk-should-never-be-read");
    expect(out).not.toMatch(/"seed"/);
    expect(out).toContain('"msg":"game opened"');
  });
});

describe("environment", () => {
  it("the server source never reads OPENROUTER_API_KEY (or any environment variable)", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const src = fileURLToPath(new URL("../src", import.meta.url));
    for (const f of readdirSync(src)) {
      const text = readFileSync(join(src, f), "utf8");
      expect(text).not.toContain("OPENROUTER");
      expect(text).not.toContain("process.env");
    }
  });
});
