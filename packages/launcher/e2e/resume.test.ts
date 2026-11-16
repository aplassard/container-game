// Stopping and resuming: Ctrl-C mid-game stops every process; --resume continues the same game
// (same id, seq not reset) to the end. A launcher that is SIGKILLed leaves no children behind,
// and its game can be resumed too. One launcher per game directory.

import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { SeatState } from "@container/server";
import { afterAll, expect, it } from "vitest";
import {
  alive,
  checkGameDb,
  MAIN,
  playHuman,
  ROOT,
  removeTemps,
  startLauncher,
  tempDir,
  waitGone,
} from "./harness.js";

afterAll(removeTemps);

const ARGS = ["--fake-agents", "--length", "short", "--agent-deadline-ms", "3000"];

it("stops cleanly on SIGINT mid-game and resumes the same game to the end", async () => {
  const first = startLauncher([...ARGS, "--seed", "31337"]);
  let second: ReturnType<typeof startLauncher> | null = null;
  try {
    await first.url();
    const game = first.game();
    const human = game.seats[0];
    if (!human) throw new Error("no human");
    const part1 = await playHuman(first.base, human.token, { until: (s) => s.seq >= 60 });
    expect(part1.state.phase).toBe("playing");
    const pids = Object.values(first.run()?.children ?? {});
    expect(pids).toHaveLength(3);

    // A second launcher on the same directory is refused while the first runs.
    const rival = startLauncher(ARGS.slice(0, 1), { dir: first.dir, resume: true });
    expect(await rival.exited()).toBe(2);
    expect(rival.out).toMatch(/another launcher \(pid \d+\) is running the game/);

    expect(await first.stop("SIGINT")).toBe(0);
    await waitGone(pids);
    expect(first.out).toMatch(/stopped\. Resume with: npm start -- --resume /);
    expect(readdirSync(first.dir)).not.toContain("launcher.lock");

    second = startLauncher(["--fake-agents"], { dir: first.dir, resume: true });
    await second.url();
    expect(second.out).toMatch(/Resumed: 3 players, short length/);
    expect(second.out).toContain(`#token=${human.token}`);
    const after = await playHuman(second.base, human.token, {
      onStep: (s: SeatState) => {
        expect(s.gameId).toBe(part1.state.gameId);
        expect(s.seq).toBeGreaterThanOrEqual(part1.state.seq);
      },
    });
    expect(after.state.phase).toBe("finished");
    expect(after.gameIds).toEqual(new Set([part1.state.gameId]));
    await second.waitFor(/game finished/);
    expect(await second.stop("SIGTERM")).toBe(0);
    const db = checkGameDb(first.dir, game);
    expect(db.open).toBe(0);
    expect(db.resolutions).toBe(db.decisions);
  } finally {
    await first.stop("SIGKILL");
    await second?.stop("SIGKILL");
  }
});

it("children never outlive a launcher that is SIGKILLed; its game resumes", async () => {
  const first = startLauncher([...ARGS, "--seed", "4711"]);
  let second: ReturnType<typeof startLauncher> | null = null;
  try {
    await first.url();
    const game = first.game();
    const human = game.seats[0];
    if (!human) throw new Error("no human");
    await playHuman(first.base, human.token, { until: (s) => s.seq >= 30 });
    const pids = Object.values(first.run()?.children ?? {});
    expect(pids).toHaveLength(3);
    for (const pid of pids) expect(alive(pid)).toBe(true);
    await first.stop("SIGKILL");
    await waitGone(pids, 10_000);

    // The stale lock and run file of the dead launcher do not block a resume.
    second = startLauncher(["--fake-agents"], { dir: first.dir, resume: true });
    await second.url();
    const result = await playHuman(second.base, human.token);
    expect(result.state.phase).toBe("finished");
    expect(await second.stop()).toBe(0);
  } finally {
    await first.stop("SIGKILL");
    await second?.stop("SIGKILL");
  }
});

it("refuses to resume a directory that holds no game", async () => {
  const launcher = startLauncher([], { dir: "/nonexistent/container-game", resume: true });
  expect(await launcher.exited()).toBe(2);
  expect(launcher.out).toMatch(/cannot resume: .* does not exist/);
});

it("a busy --port is a usage error that leaves no game directory behind", async () => {
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen({ port: 0, host: "127.0.0.1" }, r));
  const address = blocker.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const dir = join(tempDir(), "game");
    const proc = spawn(
      process.execPath,
      [MAIN, "--fake-agents", "--data", dir, "--port", String(port)],
      {
        cwd: ROOT,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    proc.stderr.setEncoding("utf8").on("data", (d: string) => {
      out += d;
    });
    const code = await new Promise<number | null>((r) => proc.once("exit", (c) => r(c)));
    expect(code).toBe(2);
    expect(out).toMatch(/port \d+ is in use/);
    expect(existsSync(dir)).toBe(false);
  } finally {
    blocker.close();
  }
});
