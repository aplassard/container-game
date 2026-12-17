import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DEFAULT_MODEL } from "@container/agent";
import { expect, it } from "vitest";
import {
  createGameFile,
  defaultDataDir,
  GAME_DB,
  parseOptions,
  UsageError,
  writeNewGame,
} from "../src/config.js";
import { DEFAULT_PI_MODEL, modelList } from "../src/models.js";
import { savedGames, setupOptions } from "../src/setup.js";

it("opens setup for plain starts, including open and port, and preserves direct game flags", () => {
  expect(parseOptions(["--open", "--port", "0"]).setup).toBe(true);
  expect(parseOptions(["--players", "3"]).setup).toBe(false);
  expect(parseOptions(["--resume", "somewhere"]).setup).toBe(false);
  expect(parseOptions(["--opponents", "pi,trader"]).setup).toBe(false);
});

it("only accepts game settings, leaving paths, port and launch options to the launcher", () => {
  const fields = {
    opponents: ["pi", "merchant", "merchant", "monte-carlo"],
    seed: 0,
    rollouts: 5,
    reasoning: "medium",
    name: "--data=/tmp",
    apiKey: "synthetic",
    port: 10,
    data: "../other",
    open: true,
  };
  const options = setupOptions(fields, ".");
  expect(options).toMatchObject({
    opponents: fields.opponents,
    players: 5,
    monteCarloRollouts: 5,
    agentReasoning: "medium",
    port: 0,
    seed: 0,
    open: false,
    data: null,
    humanName: fields.name,
    setup: false,
  });
  expect(JSON.stringify(options)).not.toContain(fields.apiKey);
  for (const bad of [
    { opponents: ["trader"] },
    { opponents: ["merchant", "pi,pi"] },
    { rollouts: 0 },
    { length: "medium" },
    { humanDeadlineMs: 0 },
    { seed: -1 },
    { name: "Pi" },
    { name: ["a"] },
  ]) {
    expect(() => setupOptions({ ...fields, ...bad }, ".")).toThrow(UsageError);
  }
});

it("offers public details for complete local saves and rejects arbitrary paths and links", () => {
  const cwd = mkdtempSync(join(tmpdir(), "setup-saves-"));
  try {
    const game = createGameFile(parseOptions(["--opponents", "trader,pi", "--seed", "100"]));
    const dir = writeNewGame(defaultDataDir(cwd, new Date()), game);
    const id = basename(dir);
    expect(savedGames(cwd)).toEqual([]);
    writeFileSync(join(dir, GAME_DB), "");
    symlinkSync(dir, `${dir}-2`);
    expect(savedGames(cwd)).toEqual([
      {
        id,
        names: ["You", "Trader", "Pi"],
        length: "standard",
        piSeats: [{ seat: 2, model: DEFAULT_PI_MODEL, scripted: false, reasoning: "off" }],
      },
    ]);
    expect(setupOptions({ resume: id, scripted: true }, cwd)).toMatchObject({
      resume: dir,
      fakeAgents: true,
    });
    for (const resume of [dir, `../${id}`, `${id}-2`]) {
      expect(() => setupOptions({ resume }, cwd)).toThrow(UsageError);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("matches the agent default and projects model IDs and capabilities from OpenRouter", () => {
  expect(DEFAULT_PI_MODEL).toBe(DEFAULT_MODEL);
  expect(
    modelList([
      null,
      {},
      { id: "bad id" },
      { id: "x/test:free", name: "Test", supported_parameters: ["tools"], description: "ignore" },
      { id: "a/b" },
    ]),
  ).toEqual([
    { id: "a/b", name: "a/b", tools: null, reasoning: null },
    { id: "x/test:free", name: "Test", tools: true, reasoning: false },
  ]);
});

it("stores only validated Pi settings and sizes shared deadlines for the highest live level", () => {
  const one = {
    seat: 1,
    model: "provider/a:free",
    reasoning: "low",
    scripted: false,
    apiKey: "secret",
  };
  const three = { seat: 3, model: "another/b", reasoning: "high", scripted: true };
  const fields = { opponents: ["pi", "merchant", "pi"], piSeats: [one, three] };
  const game = createGameFile(setupOptions(fields, "."));
  expect(game.deadlines).toMatchObject({ agentMs: 120000, bidWindowMs: 90000 });
  expect(JSON.stringify(game)).not.toContain("secret");
  expect(game.agents?.piSeats?.map((p) => p.model)).toEqual(["provider/a:free", "another/b"]);
  for (const bad of [
    [],
    [three, one],
    [one, one],
    [one, { ...three, seat: 2 }],
    [one, { ...three, reasoning: "bad" }],
    [one, { ...three, model: "sk-or-secret" }],
    [one, { ...three, model: "test/a\nother" }],
  ]) {
    expect(() => setupOptions({ ...fields, piSeats: bad }, ".")).toThrow(UsageError);
  }
});
