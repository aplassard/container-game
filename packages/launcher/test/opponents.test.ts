import { expect, it } from "vitest";
import { createGameFile, parseGameFile, parseOptions, UsageError } from "../src/config.js";
import { opponentProcess, PATHS } from "../src/launcher.js";

it("infers table size, numbers repeated opponents, and persists the lineup", () => {
  const options = parseOptions(["--opponents", "Trader, pi,Merchant,TRADER"]);
  expect(options.players).toBe(5);
  const game = createGameFile(options);
  expect(game.seats.map((s) => s.name)).toEqual(["You", "Trader 1", "Pi", "Merchant", "Trader 2"]);
  expect(game.deadlines.bidWindowMs).toBe(60000);
  expect(parseGameFile(JSON.stringify(game)).agents?.opponents).toEqual([
    "trader",
    "pi",
    "merchant",
    "trader",
  ]);
  for (const opponents of [null, "pi", ["pi"], ["pi", "trader", "appraiser", "unknown"]]) {
    expect(() =>
      parseGameFile(JSON.stringify({ ...game, agents: { reasoning: "off", opponents } })),
    ).toThrow(/agents.opponents/);
  }
});

it("shortens local sealed rounds while respecting explicit timers", () => {
  const args = ["--opponents", "appraiser,merchant", "--players", "3"];
  expect(createGameFile(parseOptions(args)).deadlines.bidWindowMs).toBe(15000);
  expect(
    createGameFile(parseOptions([...args, "--bid-window-ms", "35000"])).deadlines.bidWindowMs,
  ).toBe(35000);
  expect(
    createGameFile(parseOptions([...args, "--agent-deadline-ms", "4000"])).deadlines.bidWindowMs,
  ).toBe(4000);
});

it.each([
  ["trader"],
  ["trader,pi,pi,pi,pi"],
  ["trader,,pi"],
  ["trader,unknown"],
  ["constructor,pi"],
  ["pi,merchant", "--players", "4"],
  ["trader,merchant", "--resume", "dir"],
  ["trader,trader", "--human-name", "Trader 2"],
])("rejects an invalid lineup %s", (...args) => {
  expect(() => parseOptions(["--opponents", ...args])).toThrow(UsageError);
});

it("launches only Pi with the provider key, model settings and a database", () => {
  const parent = {
    OPENROUTER_API_KEY: "model-key",
    HTTPS_PROXY: "proxy",
    NODE_OPTIONS: "--trace-warnings",
  };
  const seat = {
    seat: 1,
    name: "name",
    token: "token",
    serverUrl: "http://127.0.0.1",
    live: true,
    reasoning: "low" as const,
    dbPath: "a.db",
    marginMs: null,
  };
  for (const kind of ["trader", "merchant", "appraiser"] as const) {
    const bot = opponentProcess(PATHS, parent, kind, seat);
    expect(bot.args.slice(-2)).toEqual([PATHS.bot, kind]);
    expect(bot.env).toEqual({
      CONTAINER_SERVER_URL: seat.serverUrl,
      CONTAINER_PLAYER_TOKEN: "token",
      CONTAINER_AGENT_NAME: "name",
    });
  }
  const pi = opponentProcess(PATHS, parent, "pi", seat);
  expect(pi.args.at(-1)).toBe(PATHS.agent);
  expect(pi.env).toMatchObject({
    OPENROUTER_API_KEY: "model-key",
    CONTAINER_AGENT_REASONING: "low",
    CONTAINER_AGENT_DB: "a.db",
  });
});

it("numbers Monte Carlo seats and validates the saved search budget", () => {
  const list = ["--opponents", "MonteCarlo,monte-carlo"];
  const g = createGameFile(parseOptions(list));
  expect(g.agents?.monteCarloRollouts).toBe(8);
  expect(g.seats.map((s) => s.name)).toEqual(["You", "Monte Carlo 1", "Monte Carlo 2"]);
  const flag = "--monte-carlo-rollouts";
  for (const bad of ["0", "65", "NaN", "0.5"]) {
    expect(() => parseOptions([...list, flag, bad])).toThrow(UsageError);
  }
  expect(() => parseOptions(["--opponents", "merchant,trader", flag, "2"])).toThrow(UsageError);
  expect(() => parseOptions(["--resume", "d", flag, "2"])).toThrow(UsageError);
  expect(() =>
    parseGameFile(JSON.stringify({ ...g, agents: { ...g.agents, monteCarloRollouts: 0 } })),
  ).toThrow(/agents.monteCarloRollouts/);
});
