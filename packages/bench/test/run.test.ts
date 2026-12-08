// Whole games, no network: a `model` contestant against a local OpenAI-compatible mock (the real
// agent path: prompt, HTTP, tool call, menu check), `faux` contestants, and scripted seats.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGame } from "../src/run-game.js";
import { loadResults, resolveSuite, runSuite } from "../src/run-suite.js";
import { parseSuite, SuiteError, schedule } from "../src/suite.js";

const CUSTOM_KEY = "bench-test-custom-key-4242";
const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "bench-test-"));
  dirs.push(d);
  return d;
};

/**
 * A chat-completions endpoint that answers with a `choose` tool call: a random option id from the
 * prompt's Options list, or now and then one that does not exist (an invalid pick).
 */
function mockModel(): { server: Server; requests: { auth: string; body: string }[] } {
  const requests: { auth: string; body: string }[] = [];
  let n = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      requests.push({ auth: String(req.headers.authorization ?? ""), body: raw });
      const body = JSON.parse(raw) as { messages: { role: string; content: unknown }[] };
      const user = [...body.messages].reverse().find((m) => m.role === "user");
      const text = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
      const options = text
        .slice(text.lastIndexOf("Options:"))
        .split(/\n|\\n/)
        .map((l) => /^- ([\w-]+):/.exec(l)?.[1])
        .filter((id): id is string => id !== undefined);
      n++;
      const option = n % 10 === 0 ? "no-such-option" : (options[(n * 7) % options.length] ?? "end");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const base = { id: `c${n}`, object: "chat.completion.chunk", created: 1, model: "mock" };
      const call = { name: "choose", arguments: JSON.stringify({ option }) };
      const delta = {
        role: "assistant",
        tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: call }],
      };
      res.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
      );
      const usage = { prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020 };
      res.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    });
  });
  return { server, requests };
}

const mock = mockModel();
let mockUrl = "";
const savedKey = process.env.CONTAINER_AGENT_CUSTOM_API_KEY;

beforeAll(async () => {
  process.env.CONTAINER_AGENT_CUSTOM_API_KEY = CUSTOM_KEY;
  await new Promise<void>((done) => mock.server.listen(0, "127.0.0.1", () => done()));
  mockUrl = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  if (savedKey === undefined) delete process.env.CONTAINER_AGENT_CUSTOM_API_KEY;
  else process.env.CONTAINER_AGENT_CUSTOM_API_KEY = savedKey;
  await new Promise<void>((done) => mock.server.close(() => done()));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const timing = { deadlineMs: 8_000, bidWindowMs: 1_500, marginMs: 300, maxGameMinutes: 2 };

describe("runGame", () => {
  it("plays a model seat through an endpoint, a faux seat and a scripted seat to the final scores", async () => {
    const suite = parseSuite({
      name: "mock",
      players: 3,
      length: "short",
      contestants: [
        {
          id: "mock",
          model: "mock-model",
          baseUrl: mockUrl,
          // $1 / $10 per million tokens: 1000 in + 20 out = $0.0012 per request.
          prices: { input: 1, output: 10 },
        },
        { id: "faux", kind: "faux" },
        { id: "bot", kind: "scripted" },
      ],
      tables: [["mock", "faux", "bot"]],
      seeds: [5],
      ...timing,
    });
    const [spec] = schedule(suite);
    if (!spec) throw new Error("no game");
    const logDir = temp();
    const result = await runGame(suite, spec, { logDir, pollWaitMs: 1_000 });

    expect(result.status).toBe("finished");
    expect(result.seats.map((s) => s.contestant)).toEqual(["mock", "faux", "bot"]);
    expect(result.ranking).toHaveLength(3);
    expect(result.seats.reduce((n, s) => n + s.win, 0)).toBeCloseTo(1, 9);
    for (const s of result.seats) expect(s.score).not.toBeNull();

    const m = result.seats[0];
    expect(m?.decisions?.asked).toBeGreaterThan(5);
    expect(m?.decisions?.byModel).toBeGreaterThan(0);
    // Every tenth reply names no option: counted, and retried within the decision.
    expect(m?.decisions?.invalidPicks).toBeGreaterThan(0);
    expect(m?.error).toBeNull();
    const requests = mock.requests.length;
    expect(m?.usage?.input).toBe(1000 * requests);
    expect(m?.usage?.cost).toBeCloseTo(0.0012 * requests, 9);
    // The endpoint got its own key; nothing else does, and no log holds it.
    expect(new Set(mock.requests.map((r) => r.auth))).toEqual(new Set([`Bearer ${CUSTOM_KEY}`]));
    expect(mock.requests[0]?.body).toContain("Your secret scoring card");
    const logs = readdirSync(logDir);
    expect(logs.sort()).toEqual([`${spec.key}-seat0.log`, `${spec.key}-seat1.log`]);
    for (const f of logs) expect(readFileSync(join(logDir, f), "utf8")).not.toContain(CUSTOM_KEY);

    // The scripted seat has no agent; the faux seat costs nothing.
    expect(result.seats[2]?.decisions).toBeNull();
    expect(result.seats[1]?.usage?.cost).toBe(0);
  }, 120_000);
});

describe("runSuite", () => {
  const suiteJson = {
    name: "resume",
    players: 3,
    length: "short",
    contestants: [
      { id: "faux-a", kind: "faux" },
      { id: "faux-b", kind: "faux" },
      { id: "bot", kind: "scripted" },
    ],
    tables: [["faux-a", "faux-b", "bot"]],
    seeds: [3],
    rotate: false,
    ...timing,
  };

  it("records each game, resumes without replaying finished ones, and refuses a different suite", async () => {
    const outDir = temp();
    const first = await runSuite(parseSuite(suiteJson), {
      outDir,
      concurrency: 2,
      pollWaitMs: 1_000,
    });
    expect(first.played).toBe(1);
    expect(first.stoppedBy).toBe("done");
    expect(loadResults(join(outDir, "games.jsonl")).map((g) => g.status)).toEqual(["finished"]);
    expect(readFileSync(join(outDir, "report.md"), "utf8")).toContain("## Leaderboard");

    // A second seed is added: only its game is played.
    const more = parseSuite({ ...suiteJson, seeds: [3, 4] });
    const second = await runSuite(more, { outDir, concurrency: 2, pollWaitMs: 1_000 });
    expect(second.played).toBe(1);
    expect(second.skipped).toBe(1);
    const summary = JSON.parse(readFileSync(join(outDir, "summary.json"), "utf8"));
    expect(summary.games).toEqual({ finished: 2, unfinished: 0, deals: 2 });

    const other = parseSuite({ ...suiteJson, players: 3, tables: [["faux-b", "faux-a", "bot"]] });
    await expect(runSuite(other, { outDir, concurrency: 1 })).rejects.toThrow(SuiteError);
  }, 120_000);

  it("runs a random league: stores its schedule seed, adds games on resume, refuses another seed", async () => {
    const outDir = temp();
    const league = {
      name: "league",
      players: 3,
      length: "short",
      contestants: [
        { id: "faux-a", kind: "faux" },
        { id: "faux-b", kind: "faux" },
        { id: "bot", kind: "scripted" },
      ],
      games: 2,
      ...timing,
    };
    const first = await runSuite(parseSuite(league), { outDir, concurrency: 2, pollWaitMs: 1_000 });
    expect(first.played).toBe(2);
    const stored = JSON.parse(readFileSync(join(outDir, "suite.json"), "utf8"));
    expect(Number.isSafeInteger(stored.scheduleSeed)).toBe(true);
    const results = loadResults(join(outDir, "games.jsonl"));
    expect(results.map((g) => g.key).sort()).toEqual(["g1", "g2"]);
    expect(results.every((g) => g.rotation === null && g.status === "finished")).toBe(true);

    // One more game: the first two are kept, and the same draw continues.
    const second = await runSuite(parseSuite({ ...league, games: 3 }), {
      outDir,
      concurrency: 2,
      pollWaitMs: 1_000,
    });
    expect(second).toMatchObject({ played: 1, skipped: 2 });
    expect(JSON.parse(readFileSync(join(outDir, "summary.json"), "utf8")).games.finished).toBe(3);

    await expect(
      runSuite(parseSuite({ ...league, scheduleSeed: (stored.scheduleSeed + 1) % 2 ** 31 }), {
        outDir,
        concurrency: 1,
      }),
    ).rejects.toThrow(SuiteError);
  }, 180_000);

  it("lets a league withdraw a contestant, even from results stored before withdrawals existed", () => {
    const outDir = temp();
    const league = {
      name: "league",
      contestants: ["m1", "m2", "m3", "m4", "m5"].map((id) => ({ id, kind: "faux" })),
      games: 10,
      ...timing,
    };
    const { withdrawn: _, ...old } = parseSuite({ ...league, scheduleSeed: 5 });
    writeFileSync(join(outDir, "suite.json"), JSON.stringify(old));
    const resolved = resolveSuite(parseSuite({ ...league, withdrawn: ["m5"] }), outDir);
    expect(resolved).toMatchObject({ scheduleSeed: 5, withdrawn: ["m5"] });
    expect(() =>
      resolveSuite(parseSuite({ ...league, games: 10, maxAttempts: 7 }), outDir),
    ).toThrow(SuiteError);
  });

  it("stops starting games once the budget is spent", async () => {
    const outDir = temp();
    // A results file whose earlier game already cost more than the budget.
    const spent = {
      key: "t9-s9-r9",
      suite: "resume",
      seats: [{ usage: { cost: 1 } }],
      status: "finished",
    };
    writeFileSync(join(outDir, "games.jsonl"), `${JSON.stringify(spent)}\n`);
    const r = await runSuite(parseSuite(suiteJson), {
      outDir,
      concurrency: 1,
      budgetUsd: 0.5,
    });
    expect(r.played).toBe(0);
    expect(r.stoppedBy).toBe("budget");
  });
});
