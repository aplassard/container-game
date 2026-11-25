// The remote-model path against a local OpenAI-compatible mock (no network): the base-URL rules,
// which key goes where, and the request shape.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentLoop, DEFAULT_SETTINGS } from "../src/agent.js";
import { createHttpApi, sleep } from "../src/api.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { Brain, isOpenRouter } from "../src/durable.js";
import { silentLogger } from "../src/log.js";
import { systemPrompt } from "../src/prompt.js";
import { autoplayer } from "../src/testing/autoplay.js";
import { StubServer } from "../src/testing/stub-server.js";
import { tempDir } from "./helpers.js";

const OPENROUTER_KEY = "openrouter-key-must-not-leave-0000";
const CUSTOM_KEY = "custom-endpoint-key-1111";

const env = {
  CONTAINER_SERVER_URL: "http://x",
  CONTAINER_PLAYER_TOKEN: "t",
  CONTAINER_AGENT_DB: "/tmp/a.sqlite",
  OPENROUTER_API_KEY: "k",
};

describe("base URL rules", () => {
  it("only the OpenRouter host gets the OpenRouter key; another endpoint is opt-in with its own key", () => {
    expect(isOpenRouter("https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouter("http://openrouter.ai/api/v1")).toBe(false);
    expect(isOpenRouter("https://openrouter.ai.evil.example/api/v1")).toBe(false);
    expect(loadConfig(env, []).baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(() => loadConfig(env, ["--base-url", "http://127.0.0.1:9/v1"])).toThrow(ConfigError);
    expect(() =>
      loadConfig(env, ["--base-url", "http://127.0.0.1:9/v1", "--allow-custom-base-url"]),
    ).toThrow(/CONTAINER_AGENT_CUSTOM_API_KEY/);
    const ok = loadConfig({ ...env, CONTAINER_AGENT_CUSTOM_API_KEY: "c" }, [
      "--base-url",
      "http://127.0.0.1:9/v1",
      "--allow-custom-base-url",
    ]);
    expect(ok.baseUrl).toBe("http://127.0.0.1:9/v1");
  });
});

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

describe("a custom endpoint", () => {
  it("gets its own key, standard fields only, and the agent plays through it", async () => {
    const saved = { ...process.env };
    process.env.OPENROUTER_API_KEY = OPENROUTER_KEY;
    process.env.CONTAINER_AGENT_CUSTOM_API_KEY = CUSTOM_KEY;
    cleanup.push(async () => {
      process.env.OPENROUTER_API_KEY = saved.OPENROUTER_API_KEY;
      process.env.CONTAINER_AGENT_CUSTOM_API_KEY = saved.CONTAINER_AGENT_CUSTOM_API_KEY;
      if (saved.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
      if (saved.CONTAINER_AGENT_CUSTOM_API_KEY === undefined)
        delete process.env.CONTAINER_AGENT_CUSTOM_API_KEY;
    });
    const stub = new StubServer({
      config: { players: 3, length: "short", seed: 9 },
      agentSeats: [1],
      deadlineMs: 20_000,
      autoplay: autoplayer(3),
    });
    await stub.start();
    cleanup.push(() => stub.stop());

    const bodies: Record<string, unknown>[] = [];
    const auths: string[] = [];
    let loopRef: AgentLoop | null = null;
    const mock: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        bodies.push(body);
        auths.push(String(req.headers.authorization ?? ""));
        const id = /Decision #(\d+)/.exec(JSON.stringify(body.messages))?.[1];
        const option = loopRef?.menuFor(Number(id))?.menu.options[0]?.id ?? "end";
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (o: unknown): void => {
          res.write(`data: ${JSON.stringify(o)}\n\n`);
        };
        const base = { id: "x", object: "chat.completion.chunk", created: 1, model: "m" };
        chunk({
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "choose", arguments: JSON.stringify({ option }) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        chunk({
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 900, completion_tokens: 20, total_tokens: 920 },
        });
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((done) => mock.listen(0, "127.0.0.1", () => done()));
    cleanup.push(() => new Promise<void>((done) => mock.close(() => done())));
    const baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`;

    const loop = new AgentLoop(
      createHttpApi({ baseUrl: stub.url, token: stub.tokens[1] ?? "" }),
      silentLogger,
      { ...DEFAULT_SETTINGS, marginMs: 1_000, pollWaitMs: 1_000 },
    );
    loopRef = loop;
    const brain = await Brain.open({
      dbPath: join(tempDir(), "a.sqlite"),
      log: silentLogger,
      maxTurns: 3,
      system: () => systemPrompt(loop.scoringCard()),
      onChoose: (d, o, p, s) => loop.choose(d, o, p, s),
      model: {
        kind: "openrouter",
        modelId: "some/model",
        baseUrl,
        reasoning: "off",
        maxTokens: 256,
        prices: { input: 0, output: 0, cacheRead: 0 },
        requestTimeoutMs: 10_000,
      },
    });
    loop.attach(brain);
    const controller = new AbortController();
    const run = loop.run(controller.signal);
    cleanup.push(async () => {
      controller.abort();
      await run.catch(() => {});
      await brain.close();
    });
    const end = Date.now() + 20_000;
    while (loop.records.filter((r) => r.by === "model").length < 3 && Date.now() < end) {
      await sleep(20);
    }
    expect(loop.records.filter((r) => r.by === "model").length).toBeGreaterThanOrEqual(3);
    expect(auths.length).toBeGreaterThan(0);
    for (const a of auths) {
      expect(a).toBe(`Bearer ${CUSTOM_KEY}`);
      expect(a).not.toContain(OPENROUTER_KEY);
    }
    const first = bodies[0] ?? {};
    expect(first.reasoning).toBeUndefined();
    expect(first.max_tokens).toBeUndefined();
    expect(first.max_completion_tokens).toBe(256);
    expect(first.tool_choice).toEqual({ type: "function", function: { name: "choose" } });
  }, 40_000);
});
