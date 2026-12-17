import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { playHuman, startLauncher } from "./harness.js";

it("plays and resumes a mixed table with only Pi using the scripted model", async () => {
  const first = startLauncher([
    "--opponents",
    "trader,pi,merchant,appraiser",
    "--fake-agents",
    "--seed",
    "31337",
    "--length",
    "short",
    "--bid-window-ms",
    "1000",
  ]);
  let second: ReturnType<typeof startLauncher> | undefined;
  try {
    await first.url();
    const game = first.game();
    expect(game.seats.map((s) => s.name)).toEqual(["You", "Trader", "Pi", "Merchant", "Appraiser"]);
    const token = game.seats[0]?.token ?? "";
    const part = await playHuman(first.base, token, { until: (s) => s.seq >= 50 });
    expect(part.state.phase).toBe("playing");
    expect(await first.stop()).toBe(0);
    second = startLauncher(["--fake-agents"], { dir: first.dir, resume: true });
    await second.url();
    expect(second.out).toContain("Trader, Pi, Merchant, Appraiser");
    const end = await playHuman(second.base, token);
    expect(end.state.gameId).toBe(part.state.gameId);
    expect(end.state.scores?.players).toHaveLength(5);
    expect(await second.stop()).toBe(0);
    for (const seat of game.seats.slice(1)) {
      const prefix = join(first.dir, `agent-${seat.seat}`);
      const log = readFileSync(`${prefix}.log`, "utf8");
      expect(log).toContain('"msg":"decision done"');
      expect(log).not.toMatch(/move rejected|bot failed/);
      expect(existsSync(`${prefix}.db`)).toBe(seat.name === "Pi");
      if (seat.name === "Pi") expect(log).toContain('"model":"faux"');
      else expect(log).toContain(`"strategy":"${seat.name.toLowerCase()}"`);
    }
  } finally {
    await first.stop("SIGKILL");
    await second?.stop("SIGKILL");
  }
});

it("runs a local-only game without model keys or Pi databases", async () => {
  const game = startLauncher([
    "--opponents",
    "merchant,appraiser",
    "--length",
    "short",
    "--seed",
    "13",
    "--bid-window-ms",
    "1000",
  ]);
  try {
    await game.url();
    expect(game.out).toContain("Local bots");
    expect(game.out).not.toMatch(/SCRIPTED|OPENROUTER/);
    const token = game.game().seats[0]?.token ?? "";
    const end = await playHuman(game.base, token);
    expect(end.state.scores?.players).toHaveLength(3);
    expect(await game.stop()).toBe(0);
    for (const seat of [1, 2]) {
      expect(existsSync(join(game.dir, `agent-${seat}.db`))).toBe(false);
      const log = readFileSync(join(game.dir, `agent-${seat}.log`), "utf8");
      expect(log).toContain('"status":"accepted"');
      expect(log).not.toMatch(/move rejected|bot failed/);
    }
  } finally {
    await game.stop("SIGKILL");
  }
});

it("reports a missing key for explicit Pi before writing a game", async () => {
  const game = startLauncher(["--opponents", "merchant,pi"]);
  try {
    expect(await game.exited()).toBe(2);
    expect(game.out).toContain("OPENROUTER_API_KEY");
    expect(existsSync(game.dir)).toBe(false);
  } finally {
    await game.stop("SIGKILL");
  }
});

it("resumes Monte Carlo with its rollout count at a mixed Pi table", async () => {
  const first = startLauncher([
    "--opponents",
    "pi,monte-carlo",
    "--monte-carlo-rollouts",
    "3",
    "--seed",
    "109",
    "--length",
    "short",
    "--fake-agents",
    "--bid-window-ms",
    "1000",
  ]);
  let second: ReturnType<typeof startLauncher> | undefined;
  try {
    await first.url();
    expect(first.game().seats.map((s) => s.name)).toEqual(["You", "Pi", "Monte Carlo"]);
    const token = first.game().seats[0]?.token ?? "";
    await playHuman(first.base, token, { until: (s) => s.seq >= 45 });
    expect(await first.stop()).toBe(0);
    second = startLauncher(["--fake-agents"], { dir: first.dir, resume: true });
    await second.url();
    expect(second.out).toContain("up to 3 rollouts");
    const result = await playHuman(second.base, token);
    expect(result.state.phase).toBe("finished");
    expect(await second.stop()).toBe(0);
    const log = readFileSync(join(first.dir, "agent-2.log"), "utf8");
    expect(log.match(/"strategy":"monte-carlo","rollouts":3/g)).toHaveLength(2);
    expect(log).toContain('"status":"accepted"');
    expect(log).not.toMatch(/bot failed|move rejected/);
    expect(existsSync(join(first.dir, "agent-2.db"))).toBe(false);
  } finally {
    await first.stop("SIGKILL");
    await second?.stop("SIGKILL");
  }
});
