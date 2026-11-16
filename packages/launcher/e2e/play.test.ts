// A whole game through the launcher: the scripted human plays seat 0 over HTTP against agent
// processes (scripted stand-ins) to final scoring; then what the launcher left behind is checked.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import {
  alive,
  checkGameDb,
  cmdlineOf,
  environOf,
  playHuman,
  removeTemps,
  startLauncher,
  waitGone,
} from "./harness.js";

afterAll(removeTemps);

const SEED = 918_273_645_501;
const FAKE_KEY = "sk-or-v1-launcher-e2e-not-a-real-key-0123456789";

it("plays a short game to final scoring; children see only their own seat", async () => {
  const t0 = Date.now();
  const launcher = startLauncher(
    ["--fake-agents", "--length", "short", "--seed", String(SEED), "--agent-deadline-ms", "4000"],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        OPENROUTER_API_KEY: FAKE_KEY,
        SOME_OTHER_SECRET: "should-not-travel",
      },
    },
  );
  try {
    const url = await launcher.url();
    const game = launcher.game();
    const [human, ...agents] = game.seats;
    if (!human) throw new Error("no human");
    expect(url).toBe(`${launcher.base}/#token=${human.token}`);
    expect(statSync(launcher.dir).mode & 0o777).toBe(0o700);

    // The children: the server has the basics only; each agent its own seat and no key (scripted).
    const run = launcher.run();
    expect(run).not.toBeNull();
    const pids = run?.children ?? {};
    expect(Object.keys(pids).sort()).toEqual(["agent-1", "agent-2", "server"]);
    const serverEnv = environOf(pids.server ?? 0);
    expect(serverEnv.OPENROUTER_API_KEY).toBeUndefined();
    expect(serverEnv.SOME_OTHER_SECRET).toBeUndefined();
    expect(Object.keys(serverEnv).sort()).toEqual(["HOME", "PATH"]);
    for (const seat of agents) {
      const pid = pids[`agent-${seat.seat}`] ?? 0;
      const env = environOf(pid);
      expect(Object.keys(env).sort()).toEqual(
        [
          "CONTAINER_AGENT_DB",
          "CONTAINER_AGENT_MARGIN_MS",
          "CONTAINER_AGENT_NAME",
          "CONTAINER_PLAYER_TOKEN",
          "CONTAINER_SERVER_URL",
          "HOME",
          "NO_PROXY",
          "PATH",
          "no_proxy",
        ].sort(),
      );
      expect(env.CONTAINER_PLAYER_TOKEN).toBe(seat.token);
      expect(env.NO_PROXY).toBe("127.0.0.1,localhost");
      expect(env.CONTAINER_AGENT_DB).toBe(join(launcher.dir, `agent-${seat.seat}.db`));
      const all = `${Object.values(env).join("\n")}\n${cmdlineOf(pid)}`;
      for (const other of game.seats) {
        if (other.seat !== seat.seat) expect(all).not.toContain(other.token);
      }
      expect(all).not.toContain(String(SEED));
      expect(all).not.toContain("game.json");
      expect(all).not.toContain("game.db");
      expect(cmdlineOf(pid)).not.toContain(seat.token);
    }
    expect(cmdlineOf(pids.server ?? 0)).not.toMatch(/[0-9a-f]{64}/);

    const result = await playHuman(launcher.base, human.token, { timeoutMs: 60_000 });
    expect(result.state.phase).toBe("finished");
    expect(result.state.scores?.players).toHaveLength(3);
    expect(result.submitted).toBeGreaterThan(5);
    await launcher.waitFor(/game finished/);
    // Agents exit 0 at the end and are not restarted; the server stays up for the final board.
    await waitGone(agents.map((s) => pids[`agent-${s.seat}`] ?? 0));
    await new Promise((r) => setTimeout(r, 1_500));
    expect(Object.keys(launcher.run()?.children ?? {})).toEqual(["server"]);
    expect(alive(pids.server ?? 0)).toBe(true);
    expect(launcher.out.match(/game finished/g)).toHaveLength(1);
    expect(launcher.out).not.toMatch(/restart/);

    expect(await launcher.stop("SIGINT")).toBe(0);
    await waitGone(Object.values(pids));
    const files = readdirSync(launcher.dir).sort();
    expect(files).not.toContain("launcher.lock");
    expect(files).not.toContain("run.json");
    for (const f of files) {
      expect(statSync(join(launcher.dir, f)).mode & 0o077, f).toBe(0);
    }

    // No secret anywhere it should not be: not the seed, the agents' tokens or the key on the
    // launcher's output; not the human's token either in any log.
    expect(launcher.out).not.toContain(String(SEED));
    expect(launcher.out).not.toContain(FAKE_KEY);
    for (const s of agents) expect(launcher.out).not.toContain(s.token);
    for (const f of files.filter((f) => f.endsWith(".log"))) {
      const text = readFileSync(join(launcher.dir, f), "utf8");
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain(String(SEED));
      expect(text).not.toContain(FAKE_KEY);
      for (const s of game.seats) expect(text, f).not.toContain(s.token);
    }

    const db = checkGameDb(launcher.dir, game);
    expect(db.open).toBe(0);
    expect(db.resolutions).toBe(db.decisions);
    expect(db.distinctResolved).toBe(db.decisions);
    expect(db.mismatched).toBe(0);
    console.log(`plain game: ${db.decisions} decisions in ${Date.now() - t0} ms`);
  } finally {
    await launcher.stop("SIGKILL");
  }
});
