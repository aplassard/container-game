import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_NAMES,
  agentMargin,
  createGameFile,
  DEFAULT_AGENT_DEADLINE_MS,
  DEFAULT_PORT,
  defaultDataDir,
  type GameFile,
  gameReasoning,
  loadGame,
  MIN_AGENT_DEADLINE_MS,
  MIN_DEADLINE_MS,
  type Options,
  parseGameFile,
  parseOptions,
  REASONING_DEADLINES,
  REASONING_LEVELS,
  randomSeed,
  reasoningWarnings,
  USAGE,
  UsageError,
  writeNewGame,
} from "../src/config.js";

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "launcher-config-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SEED = 7_340_918_273_651;

describe("parseOptions", () => {
  it("has the documented defaults", () => {
    const o = parseOptions([]);
    expect(o).toEqual({
      help: false,
      setup: true,
      resume: null,
      players: 3,
      length: "standard",
      seed: null,
      port: DEFAULT_PORT,
      portFallForward: true,
      agentDeadlineMs: DEFAULT_AGENT_DEADLINE_MS,
      humanDeadlineMs: null,
      bidWindowMs: null,
      data: null,
      fakeAgents: false,
      opponents: null,
      humanName: "You",
      open: false,
      agentMarginMs: null,
      agentMaxRestarts: 10,
      agentReasoning: "off",
    } satisfies Options);
  });

  it("parses every flag", () => {
    const o = parseOptions([
      "--players",
      "5",
      "--length",
      "short",
      "--seed",
      String(SEED),
      "--port=0",
      "--agent-deadline-ms",
      "4000",
      "--human-deadline-ms",
      "60000",
      "--bid-window-ms",
      "3000",
      "--data",
      "x/y",
      "--fake-agents",
      "--human-name",
      "  Ann  ",
      "--open",
      "--agent-margin-ms",
      "300",
      "--agent-max-restarts",
      "0",
      "--agent-reasoning",
      "medium",
    ]);
    expect(o).toMatchObject({
      players: 5,
      length: "short",
      seed: SEED,
      port: 0,
      portFallForward: false,
      agentDeadlineMs: 4000,
      humanDeadlineMs: 60000,
      bidWindowMs: 3000,
      data: "x/y",
      fakeAgents: true,
      humanName: "Ann",
      open: true,
      agentMarginMs: 300,
      agentMaxRestarts: 0,
      agentReasoning: "medium",
    });
    expect(parseOptions(["--help"]).help).toBe(true);
    expect(parseOptions(["-h"]).help).toBe(true);
  });

  it.each([
    [["--players", "2"], /--players/],
    [["--players", "6"], /--players/],
    [["--length", "long"], /--length/],
    [["--port", "70000"], /--port/],
    [["--port", "-1"], /invalid arguments|--port/],
    [["--agent-deadline-ms", "1999"], /--agent-deadline-ms/],
    [["--agent-deadline-ms", "1e5"], /--agent-deadline-ms/],
    [["--human-name", ""], /--human-name/],
    [["--human-name", "x".repeat(33)], /--human-name/],
    [["--human-name", "a\u0007b"], /--human-name/],
    [["--human-name", AGENT_NAMES[0] ?? ""], /--human-name/],
    [["--bogus"], /unknown option/],
    [["stray"], /invalid arguments/],
    [["--resume", "d", "--players", "4"], /--players cannot be combined with --resume/],
    [["--resume", "d", "--seed", "1"], /--seed cannot be combined/],
    [["--resume", "d", "--bid-window-ms", "5000"], /--bid-window-ms cannot be combined/],
    [["--bid-window-ms", "999"], /--bid-window-ms/],
    [["--agent-reasoning", "max"], /--agent-reasoning must be off, low, medium or high/],
    [["--agent-reasoning", "HIGH"], /--agent-reasoning must be/],
    [["--agent-reasoning"], /invalid arguments/],
    [["--resume", "d", "--agent-reasoning", "high"], /--agent-reasoning cannot be combined/],
    [["--resume", ""], /--resume needs/],
    [["--data", ""], /--data needs/],
  ])("refuses %j", (argv, message) => {
    expect(() => parseOptions(argv)).toThrow(UsageError);
    expect(() => parseOptions(argv)).toThrow(message);
  });

  it("never quotes a mistyped seed", () => {
    for (const argv of [
      ["--seed", "12345x987"],
      ["--seed", "-12345987"],
      ["--seed=99999999999999999999"],
      ["--seed"],
    ]) {
      let message = "";
      try {
        parseOptions(argv);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toMatch(/12345|9999/);
    }
  });

  it("allows the runtime flags with --resume", () => {
    const o = parseOptions(["--resume", "d", "--fake-agents", "--port", "0", "--open"]);
    expect(o).toMatchObject({ resume: "d", fakeAgents: true, port: 0, open: true });
  });

  it("the usage text documents every flag", () => {
    for (const flag of [
      "--players",
      "--opponents",
      "--length",
      "--human-name",
      "--fake-agents",
      "--port",
      "--data",
      "--resume",
      "--open",
      "--seed",
      "--agent-deadline-ms",
      "--human-deadline-ms",
      "--agent-margin-ms",
      "--agent-max-restarts",
      "--agent-reasoning",
      "off|low|medium|high",
      "OPENROUTER_API_KEY",
    ]) {
      expect(USAGE).toContain(flag);
    }
  });
});

describe("--agent-reasoning", () => {
  it("defaults the agent deadline per level, keeping an explicit one", () => {
    expect(parseOptions(["--agent-reasoning", "off"]).agentDeadlineMs).toBe(
      DEFAULT_AGENT_DEADLINE_MS,
    );
    for (const level of ["low", "medium", "high"] as const) {
      const o = parseOptions(["--agent-reasoning", level]);
      expect(o.agentReasoning).toBe(level);
      expect(o.agentDeadlineMs).toBe(REASONING_DEADLINES[level].agentMs);
      expect(o.bidWindowMs).toBeNull();
      const explicit = parseOptions([
        "--agent-reasoning",
        level,
        "--agent-deadline-ms",
        "30000",
        "--bid-window-ms",
        "20000",
      ]);
      expect(explicit).toMatchObject({ agentDeadlineMs: 30_000, bidWindowMs: 20_000 });
    }
    expect(REASONING_DEADLINES.high).toEqual({ agentMs: 240_000, bidWindowMs: 180_000 });
  });

  it("is written to the game file with the level's bid window, and read back", () => {
    for (const level of REASONING_LEVELS) {
      const g = createGameFile(parseOptions(["--agent-reasoning", level]));
      expect(g.agents).toEqual({ reasoning: level });
      expect(g.deadlines.bidWindowMs).toBe(
        level === "off" ? 60_000 : REASONING_DEADLINES[level].bidWindowMs,
      );
      expect(parseGameFile(JSON.stringify(g))).toEqual(g);
      expect(gameReasoning(g)).toBe(level);
      // The level's own defaults never warn.
      expect(reasoningWarnings(g)).toEqual([]);
    }
    // Never a bid window longer than the agent deadline it would default from.
    const short = createGameFile(
      parseOptions(["--agent-reasoning", "high", "--agent-deadline-ms", "30000"]),
    );
    expect(short.deadlines).toMatchObject({ agentMs: 30_000, bidWindowMs: 30_000 });
    // An explicit bid window is kept as given.
    const given = createGameFile(
      parseOptions(["--agent-reasoning", "high", "--bid-window-ms", "5000"]),
    );
    expect(given.deadlines).toMatchObject({ agentMs: 240_000, bidWindowMs: 5_000 });
  });

  it("is off for a game file written before it existed; a bad one is refused", () => {
    const g = createGameFile(parseOptions(["--agent-reasoning", "high"]));
    const { agents: _, ...old } = g;
    expect(parseGameFile(JSON.stringify(old)).agents).toBeUndefined();
    expect(gameReasoning(parseGameFile(JSON.stringify(old)))).toBe("off");
    expect(reasoningWarnings(old)).toEqual([]);
    expect(() => parseGameFile(JSON.stringify({ ...g, agents: { reasoning: "max" } }))).toThrow(
      /agents\.reasoning/,
    );
    expect(() => parseGameFile(JSON.stringify({ ...g, agents: null }))).toThrow(/agents/);
    expect(() => parseGameFile(JSON.stringify({ ...g, agents: {} }))).toThrow(/agents\.reasoning/);
  });

  it("warns about deadlines too short for the level, never with reasoning off", () => {
    const at = (argv: string[]) => reasoningWarnings(createGameFile(parseOptions(argv)));
    expect(at(["--agent-deadline-ms", "5000"])).toEqual([]);
    const short = at(["--agent-reasoning", "high", "--agent-deadline-ms", "180000"]);
    expect(short).toEqual([
      "the agent deadline (180 s) is short for reasoning high; 240 s or more is recommended",
    ]);
    const both = at(["--agent-reasoning", "low", "--agent-deadline-ms", "60000"]);
    expect(both).toEqual([
      "the agent deadline (60 s) is short for reasoning low; 120 s or more is recommended",
      "the bid window (60 s) is short for reasoning low; 90 s or more is recommended",
    ]);
    expect(at(["--agent-reasoning", "medium", "--bid-window-ms", "60000"])).toEqual([
      "the bid window (60 s) is short for reasoning medium; 150 s or more is recommended",
    ]);
    // A game file without a bid window: the server's default, min(60 s, the agent deadline).
    const g = createGameFile(parseOptions(["--agent-reasoning", "low"]));
    expect(
      reasoningWarnings({ ...g, deadlines: { agentMs: g.deadlines.agentMs, humanMs: null } }),
    ).toEqual(["the bid window (60 s) is short for reasoning low; 90 s or more is recommended"]);
  });

  it("round-trips through the game file on disk for --resume", () => {
    const dir = writeNewGame(
      join(temp(), "g"),
      createGameFile(parseOptions(["--agent-reasoning", "high"])),
    );
    writeFileSync(join(dir, "game.db"), "");
    const { game } = loadGame(dir);
    expect(gameReasoning(game)).toBe("high");
    expect(game.deadlines).toEqual({ agentMs: 240_000, humanMs: null, bidWindowMs: 180_000 });
  });
});

describe("agentMargin", () => {
  it("keeps the agent's default for long deadlines", () => {
    expect(agentMargin(90_000, null)).toEqual({ marginMs: null, adjusted: false });
    expect(agentMargin(20_000, null)).toEqual({ marginMs: null, adjusted: false });
  });
  it("scales the margin down for short deadlines", () => {
    expect(agentMargin(4_000, null)).toEqual({ marginMs: 1_000, adjusted: true });
    expect(agentMargin(19_999, null).marginMs).toBeLessThan(10_000);
  });
  it("passes an explicit margin and refuses one that does not fit", () => {
    expect(agentMargin(4_000, 300)).toEqual({ marginMs: 300, adjusted: false });
    expect(() => agentMargin(4_000, 4_000)).toThrow(UsageError);
    expect(() => agentMargin(4_000, 9_000)).toThrow(/smaller than the agent deadline/);
  });
});

describe("game file", () => {
  const options = (extra: string[] = []): Options =>
    parseOptions(["--human-name", "Ann", ...extra]);

  it("seats the human first and agents after, with unique 32-byte hex tokens", () => {
    const g = createGameFile(options(["--players", "5", "--seed", String(SEED)]));
    expect(g.config).toEqual({ players: 5, length: "standard", seed: SEED });
    // The bid window defaults to min(60 s, the agent deadline) and is written out.
    expect(g.deadlines).toEqual({
      agentMs: DEFAULT_AGENT_DEADLINE_MS,
      humanMs: null,
      bidWindowMs: 60_000,
    });
    expect(createGameFile(options(["--agent-deadline-ms", "4000"])).deadlines.bidWindowMs).toBe(
      4000,
    );
    expect(createGameFile(options(["--bid-window-ms", "7000"])).deadlines.bidWindowMs).toBe(7000);
    expect(g.seats.map((s) => [s.seat, s.kind, s.name])).toEqual([
      [0, "human", "Ann"],
      [1, "agent", AGENT_NAMES[0]],
      [2, "agent", AGENT_NAMES[1]],
      [3, "agent", AGENT_NAMES[2]],
      [4, "agent", AGENT_NAMES[3]],
    ]);
    const tokens = g.seats.map((s) => s.token);
    for (const t of tokens) expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(tokens).size).toBe(5);
  });

  it("re-draws a colliding token", () => {
    const fixed = Buffer.alloc(32, 1);
    let calls = 0;
    const random = (n: number): Buffer => {
      calls += 1;
      return calls <= 2 && n === 32 ? fixed : randomBytes(n);
    };
    const g = createGameFile(options(), random);
    expect(new Set(g.seats.map((s) => s.token)).size).toBe(3);
  });

  it("draws a fresh safe-integer seed when none is given", () => {
    const seeds = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const g = createGameFile(options());
      expect(Number.isSafeInteger(g.config.seed)).toBe(true);
      seeds.add(g.config.seed);
    }
    expect(seeds.size).toBeGreaterThan(15);
    expect(randomSeed(() => Buffer.alloc(6, 0xff))).toBe(2 ** 48 - 1);
  });

  it("is written owner-only into an owner-only directory, never over an existing game", () => {
    const root = temp();
    const g = createGameFile(options(["--seed", String(SEED)]));
    const dir = writeNewGame(join(root, "a", "game"), g);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const file = join(dir, "game.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(g);
    expect(() => writeNewGame(dir, g)).toThrow(/not empty/);
  });

  it("round-trips through parseGameFile and refuses broken files by field name only", () => {
    const g = createGameFile(options(["--seed", String(SEED)]));
    expect(parseGameFile(JSON.stringify(g))).toEqual(g);
    // A game file written before the bid window existed still reads.
    const old = { ...g, deadlines: { agentMs: g.deadlines.agentMs, humanMs: null } };
    expect(parseGameFile(JSON.stringify(old))).toEqual(old);
    const broken: [unknown, RegExp][] = [
      [{ ...g, config: { ...g.config, seed: "x" } }, /config\.seed/],
      [{ ...g, config: { ...g.config, players: 7 } }, /config\.players/],
      [{ ...g, deadlines: { agentMs: 0, humanMs: null } }, /deadlines\.agentMs/],
      [{ ...g, deadlines: { ...g.deadlines, bidWindowMs: 0 } }, /deadlines\.bidWindowMs/],
      [{ ...g, seats: g.seats.slice(1) }, /seats/],
      [{ ...g, seats: [g.seats[0], g.seats[0], g.seats[2]] }, /seats\[1\]/],
      [{ ...g, seats: g.seats.map((s) => ({ ...s, token: "short" })) }, /seats\[0\]/],
    ];
    for (const [value, message] of broken) {
      let text = "";
      try {
        parseGameFile(JSON.stringify(value));
      } catch (error) {
        text = (error as Error).message;
      }
      expect(text).toMatch(message);
      expect(text).not.toContain(String(SEED));
      for (const s of g.seats) expect(text).not.toContain(s.token);
    }
    expect(() => parseGameFile("{nope")).toThrow(/not valid JSON/);
  });

  it("refuses a game file whose deadlines are below this build's minimums, saying why", () => {
    const g = createGameFile(options(["--seed", String(SEED)]));
    const at = (deadlines: Partial<GameFile["deadlines"]>) =>
      JSON.stringify({ ...g, deadlines: { ...g.deadlines, ...deadlines } });
    // At the minimums, it reads.
    const edge = { agentMs: MIN_AGENT_DEADLINE_MS, humanMs: MIN_DEADLINE_MS };
    expect(parseGameFile(at({ ...edge, bidWindowMs: MIN_DEADLINE_MS })).deadlines).toEqual({
      ...edge,
      bidWindowMs: MIN_DEADLINE_MS,
    });
    // An agent deadline of 1-2 s, which builds before 2026-11-16 allowed: refused, not clamped
    // (the server holds the same deadlines and would refuse a changed file).
    for (const agentMs of [1_000, MIN_AGENT_DEADLINE_MS - 1]) {
      expect(() => parseGameFile(at({ agentMs }))).toThrow(
        /agent deadline \(deadlines\.agentMs\) is below this build's minimum of 2000 ms: an earlier build made it, and it cannot be resumed; start a new game/,
      );
    }
    expect(() => parseGameFile(at({ humanMs: MIN_DEADLINE_MS - 1 }))).toThrow(/deadlines\.humanMs/);
    expect(() => parseGameFile(at({ bidWindowMs: MIN_DEADLINE_MS - 1 }))).toThrow(
      /deadlines\.bidWindowMs/,
    );
    // Through --resume, the same message.
    const dir = writeNewGame(join(temp(), "old"), {
      ...g,
      deadlines: { ...g.deadlines, agentMs: 1_500 },
    });
    writeFileSync(join(dir, "game.db"), "");
    expect(() => loadGame(dir)).toThrow(/^cannot resume: the game file's agent deadline/);
  });

  it("loadGame refuses a missing, empty or unstarted directory", () => {
    const root = temp();
    expect(() => loadGame(join(root, "missing"))).toThrow(/does not exist/);
    writeFileSync(join(root, "file"), "");
    expect(() => loadGame(join(root, "file"))).toThrow(/not a directory/);
    expect(() => loadGame(root)).toThrow(/no readable game\.json/);
    const g: GameFile = createGameFile(options());
    const dir = writeNewGame(join(root, "g"), g);
    expect(() => loadGame(dir)).toThrow(/no game\.db/);
    writeFileSync(join(dir, "game.db"), "");
    expect(loadGame(dir)).toEqual({ dir, game: g });
    writeFileSync(join(dir, "game.json"), "{}");
    expect(() => loadGame(dir)).toThrow(/cannot resume: the game file has an invalid config/);
  });

  it("names the default data directory by time, uniquely", () => {
    const root = temp();
    const now = new Date("2026-11-16T10:20:30.456Z");
    const a = defaultDataDir(root, now);
    expect(a).toBe(join(root, ".container-game", "2026-11-16T10-20-30Z"));
    writeNewGame(a, createGameFile(options()));
    expect(defaultDataDir(root, now)).toBe(`${a}-2`);
  });
});
