// Reasoning levels: the config (flag, env, per-level defaults, explicit overrides, the custom
// endpoint), and the OpenRouter request and response on the wire: what is sent for `off` and for a
// level, that a streamed reply with reasoning still yields the tool call, and that the usage and
// cost count the reasoning tokens. No network: `fetch` is stubbed for the OpenRouter host only.

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { Brain, CUSTOM_PROVIDER, OPENROUTER_PROVIDER, providerPayload } from "../src/durable.js";
import { silentLogger } from "../src/log.js";
import { REASONING_DEFAULTS, REASONING_LEVELS, type ReasoningLevel } from "../src/reasoning.js";
import { tempDir } from "./helpers.js";

const env = {
  CONTAINER_SERVER_URL: "http://x",
  CONTAINER_PLAYER_TOKEN: "t",
  CONTAINER_AGENT_DB: "/tmp/a.sqlite",
  OPENROUTER_API_KEY: "k",
};

describe("reasoning config", () => {
  it("is off by default, with today's limits", () => {
    const c = loadConfig(env, []);
    expect(c.reasoning).toBe("off");
    expect(c.maxTokens).toBe(256);
    expect(c.requestTimeoutMs).toBe(30_000);
    expect(c.settings.noDeadlineMs).toBe(60_000);
  });

  it("reads the flag and the env (the flag wins), with each level's defaults", () => {
    for (const level of REASONING_LEVELS) {
      const c = loadConfig(env, ["--reasoning", level]);
      expect(c.reasoning).toBe(level);
      expect(c.maxTokens).toBe(REASONING_DEFAULTS[level].maxTokens);
      expect(c.requestTimeoutMs).toBe(REASONING_DEFAULTS[level].requestTimeoutMs);
      expect(c.settings.noDeadlineMs).toBe(REASONING_DEFAULTS[level].noDeadlineMs);
      expect(loadConfig({ ...env, CONTAINER_AGENT_REASONING: level }, []).reasoning).toBe(level);
    }
    expect(REASONING_DEFAULTS.high).toEqual({
      maxTokens: 16_000,
      requestTimeoutMs: 230_000,
      noDeadlineMs: 230_000,
    });
    const both = loadConfig({ ...env, CONTAINER_AGENT_REASONING: "low" }, ["--reasoning=medium"]);
    expect(both.reasoning).toBe("medium");
    expect(loadConfig({ ...env, CONTAINER_AGENT_REASONING: "off" }, []).reasoning).toBe("off");
  });

  it("keeps explicit limits over the level's defaults", () => {
    const flag = loadConfig(env, ["--reasoning", "high", "--max-tokens", "4000"]);
    expect(flag.maxTokens).toBe(4000);
    const viaEnv = loadConfig(
      {
        ...env,
        CONTAINER_AGENT_REASONING: "high",
        CONTAINER_AGENT_MAX_TOKENS: "3000",
        CONTAINER_AGENT_REQUEST_TIMEOUT_MS: "45000",
        CONTAINER_AGENT_NO_DEADLINE_MS: "5000",
      },
      [],
    );
    expect(viaEnv).toMatchObject({ reasoning: "high", maxTokens: 3000, requestTimeoutMs: 45_000 });
    expect(viaEnv.settings.noDeadlineMs).toBe(5000);
    expect(loadConfig(env, ["--max-tokens", "512"]).maxTokens).toBe(512);
  });

  it("refuses an empty level rather than taking it for off", () => {
    expect(() => loadConfig(env, ["--reasoning="])).toThrow(/must be off, low, medium or high/);
    expect(() => loadConfig(env, ["--reasoning"])).toThrow(/must be off, low, medium or high/);
    expect(() => loadConfig({ ...env, CONTAINER_AGENT_REASONING: "" }, [])).toThrow(ConfigError);
  });

  it.each([["max"], ["HIGH"], ["true"], ["none"]])("refuses the level %j", (value) => {
    expect(() => loadConfig(env, ["--reasoning", value])).toThrow(ConfigError);
    expect(() => loadConfig({ ...env, CONTAINER_AGENT_REASONING: value }, [])).toThrow(
      /--reasoning \(CONTAINER_AGENT_REASONING\) must be off, low, medium or high/,
    );
  });

  it("refuses a level on a custom endpoint, which gets no OpenRouter fields", () => {
    const custom = { ...env, CONTAINER_AGENT_CUSTOM_API_KEY: "c" };
    const argv = ["--base-url", "http://127.0.0.1:9/v1", "--allow-custom-base-url"];
    expect(loadConfig(custom, argv).reasoning).toBe("off");
    expect(loadConfig(custom, [...argv, "--reasoning", "off"]).reasoning).toBe("off");
    expect(() => loadConfig(custom, [...argv, "--reasoning", "low"])).toThrow(
      /only supported on OpenRouter; a custom base URL needs --reasoning off/,
    );
  });

  it("is accepted, and unused, with the scripted model", () => {
    const { OPENROUTER_API_KEY: _, ...noKey } = env;
    const c = loadConfig({ ...noKey, CONTAINER_AGENT_FAUX: "1" }, ["--reasoning", "high"]);
    expect(c).toMatchObject({ faux: true, reasoning: "high" });
  });
});

describe("the request payload", () => {
  const base = { model: "m", messages: [], max_completion_tokens: 256 };
  it("on OpenRouter: reasoning disabled for off, an effort for a level", () => {
    expect(providerPayload(base, OPENROUTER_PROVIDER, "off")).toEqual({
      ...base,
      reasoning: { enabled: false },
      tool_choice: { type: "function", function: { name: "choose" } },
      parallel_tool_calls: false,
    });
    for (const level of ["low", "medium", "high"] as const) {
      expect(providerPayload(base, OPENROUTER_PROVIDER, level)?.reasoning).toEqual({
        effort: level,
      });
    }
  });
  it("lets an Anthropic model that reasons pick the tool itself (forcing it turns thinking off)", () => {
    const claude = { ...base, model: "anthropic/claude-haiku-5.5" };
    expect(providerPayload(claude, OPENROUTER_PROVIDER, "low")?.tool_choice).toBe("auto");
    expect(providerPayload(claude, OPENROUTER_PROVIDER, "off")?.tool_choice).toEqual({
      type: "function",
      function: { name: "choose" },
    });
    expect(providerPayload(base, OPENROUTER_PROVIDER, "high")?.tool_choice).toEqual({
      type: "function",
      function: { name: "choose" },
    });
  });
  it("on another endpoint: standard fields only", () => {
    const p = providerPayload(base, CUSTOM_PROVIDER, "off");
    expect(p?.reasoning).toBeUndefined();
    expect(p?.tool_choice).toEqual({ type: "function", function: { name: "choose" } });
    expect(providerPayload(null, OPENROUTER_PROVIDER, "high")).toBeUndefined();
  });
});

// --- On the wire -------------------------------------------------------------------------------

const FAKE_KEY = "sk-or-test-not-a-real-key-0000";
const PRICES = { input: 0.038, output: 0.5, cacheRead: 0.01 };

interface Captured {
  url: string;
  auth: string;
  body: Record<string, unknown>;
}

/** An OpenRouter-style SSE reply: reasoning deltas first, then the `choose` call, then usage. */
function sse(reasoning: boolean, usage: Record<string, unknown>, option = "pick-me"): string {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "m" };
  const chunks: unknown[] = [];
  if (reasoning) {
    for (const part of ["Weighing the options. ", "The first one is fine."]) {
      chunks.push({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: "",
              reasoning: part,
              reasoning_details: [{ type: "reasoning.text", text: part, format: "unknown" }],
            },
            finish_reason: null,
          },
        ],
      });
    }
  }
  chunks.push({
    ...base,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${option}`,
              type: "function",
              function: { name: "choose", arguments: JSON.stringify({ option }) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
  chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  chunks.push({ ...base, choices: [], usage });
  return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
}

let cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

function useFakeKey(): void {
  const saved = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = FAKE_KEY;
  cleanup.push(() => {
    if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved;
  });
}

/** Stubs `fetch` for the OpenRouter host only; `reply` answers the n-th request (from 1). */
function stubOpenRouter(
  reply: (n: number, init: RequestInit | undefined) => Response | Promise<Response>,
): Captured[] {
  const captured: Captured[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://openrouter.ai/")) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    captured.push({
      url,
      auth: headers.get("authorization") ?? "",
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return reply(captured.length, init);
  });
  cleanup.push(() => {
    vi.unstubAllGlobals();
  });
  return captured;
}

const streamed = (body: string): Response =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

function openBrain(
  dbPath: string,
  reasoning: ReasoningLevel,
  onChoose: (decision: number, option: unknown) => { text: string; terminate: boolean },
): Promise<Brain> {
  return Brain.open({
    dbPath,
    log: silentLogger,
    maxTurns: 3,
    system: () => "rules",
    onChoose: async (decision, option) => onChoose(decision, option),
    model: {
      kind: "openrouter",
      modelId: "some/model",
      baseUrl: "https://openrouter.ai/api/v1",
      reasoning,
      maxTokens: REASONING_DEFAULTS[reasoning].maxTokens,
      prices: PRICES,
      requestTimeoutMs: 10_000,
    },
  });
}

async function oneDecision(
  reasoning: ReasoningLevel,
  usage: Record<string, unknown>,
): Promise<{
  captured: Captured[];
  chosen: unknown[];
  totals: Awaited<ReturnType<Brain["usage"]>>;
}> {
  useFakeKey();
  const captured = stubOpenRouter(() => streamed(sse(reasoning !== "off", usage)));
  const chosen: unknown[] = [];
  const brain = await openBrain(join(tempDir(), "a.sqlite"), reasoning, (decision, option) => {
    chosen.push({ decision, option });
    return { text: "Accepted. Your move is done.", terminate: true };
  });
  cleanup.push(() => brain.close());
  brain.resume();
  const outcome = await brain.ask(
    7,
    1,
    "Decision #7. Options: pick-me",
    15_000,
    new AbortController().signal,
  );
  expect(outcome).toEqual({ status: "done" });
  return { captured, chosen, totals: await brain.usage() };
}

describe("OpenRouter on the wire (fetch stubbed)", () => {
  it("off: reasoning disabled, 256 output tokens, the tool call parsed, cost from the prices", async () => {
    const { captured, chosen, totals } = await oneDecision("off", {
      prompt_tokens: 1000,
      completion_tokens: 20,
      total_tokens: 1020,
    });
    expect(captured).toHaveLength(1);
    const body = captured[0]?.body ?? {};
    expect(captured[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(captured[0]?.auth).toBe(`Bearer ${FAKE_KEY}`);
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.max_completion_tokens).toBe(256);
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "choose" } });
    expect(body.parallel_tool_calls).toBe(false);
    expect(chosen).toEqual([{ decision: 7, option: "pick-me" }]);
    expect(totals).toMatchObject({ input: 1000, output: 20, reasoning: 0 });
    expect(totals.cost).toBeCloseTo((1000 * 0.038 + 20 * 0.5) / 1e6, 12);
  }, 20_000);

  it("high: an effort, 16000 output tokens; reasoning before the call; its tokens counted and billed", async () => {
    const { captured, chosen, totals } = await oneDecision("high", {
      prompt_tokens: 1000,
      completion_tokens: 6000,
      completion_tokens_details: { reasoning_tokens: 5900 },
      total_tokens: 7000,
      cost: 0.0031,
      is_byok: false,
    });
    expect(captured).toHaveLength(1);
    const body = captured[0]?.body ?? {};
    expect(body.reasoning).toEqual({ effort: "high" });
    expect(body.max_completion_tokens).toBe(16_000);
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "choose" } });
    expect(chosen).toEqual([{ decision: 7, option: "pick-me" }]);
    // completion_tokens already includes the reasoning tokens; OpenRouter's billed cost wins.
    expect(totals).toMatchObject({ input: 1000, output: 6000, reasoning: 5900 });
    expect(totals.cost).toBeCloseTo(0.0031, 12);
  }, 20_000);

  it("high without a billed cost: priced from the tokens, reasoning included", async () => {
    const { totals } = await oneDecision("high", {
      prompt_tokens: 1000,
      completion_tokens: 6000,
      completion_tokens_details: { reasoning_tokens: 5900 },
      total_tokens: 7000,
    });
    expect(totals.cost).toBeCloseTo((1000 * 0.038 + 6000 * 0.5) / 1e6, 12);
  }, 20_000);

  it("refuses a level on a custom endpoint when opened directly", async () => {
    await expect(
      Brain.open({
        dbPath: join(tempDir(), "a.sqlite"),
        log: silentLogger,
        maxTurns: 3,
        system: () => "rules",
        onChoose: async () => ({ text: "", terminate: true }),
        model: {
          kind: "openrouter",
          modelId: "some/model",
          baseUrl: "http://127.0.0.1:9/v1",
          reasoning: "low",
          maxTokens: 8000,
          prices: PRICES,
          requestTimeoutMs: 10_000,
        },
      }),
    ).rejects.toThrow(/only supported on OpenRouter/);
  });
});

describe("a second tool round (fetch stubbed)", () => {
  it("sends the first round's reasoning and call back, also after the store is closed and reopened", async () => {
    useFakeKey();
    const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 };
    let hung = false;
    const captured = stubOpenRouter((n, init) => {
      if (n === 1) return streamed(sse(true, usage, "bad"));
      if (n === 2) {
        // The second round is in flight when the process "stops": it never answers.
        hung = true;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      }
      return streamed(sse(true, usage, "pick-me"));
    });
    const chosen: unknown[] = [];
    const onChoose = (_decision: number, option: unknown) => {
      chosen.push(option);
      return option === "bad"
        ? { text: "Not accepted: bad is not an option. Call choose again.", terminate: false }
        : { text: "Accepted. Your move is done.", terminate: true };
    };
    const dbPath = join(tempDir(), "a.sqlite");
    const content = "Decision #7. Options: pick-me";

    const first = await openBrain(dbPath, "high", onChoose);
    first.resume();
    const pending = first
      .ask(7, 1, content, 15_000, new AbortController().signal)
      .catch((error: unknown) => error);
    for (let i = 0; i < 250 && !hung; i++) await new Promise((r) => setTimeout(r, 20));
    expect(hung).toBe(true);
    await first.close();
    await pending;

    // Reopened on the same file: the run resumes with a fresh second-round request.
    const second = await openBrain(dbPath, "high", onChoose);
    cleanup.push(() => second.close());
    second.resume();
    const outcome = await second.ask(7, 1, content, 15_000, new AbortController().signal);
    expect(outcome).toEqual({ status: "done" });
    expect(chosen).toEqual(["bad", "pick-me"]);
    expect(captured).toHaveLength(3);

    // Both second-round requests (the cut one and the one after the reopen) carry the first
    // round's assistant turn: its tool call and its reasoning, as reasoning_details.
    for (const { body } of captured.slice(1)) {
      expect(body.reasoning).toEqual({ effort: "high" });
      const messages = body.messages as Record<string, unknown>[];
      const assistant = messages.filter((m) => m.role === "assistant");
      expect(assistant).toHaveLength(1);
      expect(assistant[0]?.tool_calls).toEqual([
        {
          id: "call_bad",
          type: "function",
          function: { name: "choose", arguments: JSON.stringify({ option: "bad" }) },
        },
      ]);
      expect(assistant[0]?.reasoning_details).toEqual([
        {
          type: "reasoning.text",
          text: "Weighing the options. The first one is fine.",
          format: "unknown",
        },
      ]);
      const tool = messages.find((m) => m.role === "tool");
      expect(JSON.stringify(tool?.content)).toContain("Not accepted");
    }
    // The first request had no assistant turn yet.
    const firstMessages = captured[0]?.body.messages as Record<string, unknown>[];
    expect(firstMessages.some((m) => m.role === "assistant")).toBe(false);
  }, 30_000);
});
