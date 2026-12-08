import { describe, expect, it } from "vitest";
import { preflight, preflightAll } from "../src/preflight.js";
import { parseSuite } from "../src/suite.js";

const suite = parseSuite({
  players: 3,
  contestants: [
    { id: "off", model: "vendor/a" },
    { id: "low", model: "vendor/b", reasoning: "low" },
    { id: "local", model: "m", baseUrl: "http://127.0.0.1:9/v1" },
    { id: "bot", kind: "scripted" },
  ],
  tables: [["off", "low", "bot"]],
  seeds: [1],
});
const model = (id: string) => {
  const c = suite.contestants.find((x) => x.id === id);
  if (c?.kind !== "model") throw new Error("not a model");
  return c;
};
const env = { OPENROUTER_API_KEY: "or-key", CONTAINER_AGENT_CUSTOM_API_KEY: "custom-key" };

function fake(status: number, body: unknown, seen: { url: string; init: RequestInit }[] = []) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

const toolCall = {
  choices: [
    {
      finish_reason: "tool_calls",
      message: { tool_calls: [{ function: { name: "choose", arguments: '{"option":"end"}' } }] },
    },
  ],
  usage: { completion_tokens: 15, cost: 0.00007 },
};

describe("preflight", () => {
  it("sends the agent's request shape: forced tool, output limit, OpenRouter's reasoning field", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const ok = await preflight(model("off"), env, fake(200, toolCall, seen));
    expect(ok.ok).toBe(true);
    expect(ok.detail).toContain("15 output tokens");
    const sent = JSON.parse(String(seen[0]?.init.body));
    expect(seen[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent.reasoning).toEqual({ enabled: false });
    expect(sent.tool_choice).toEqual({ type: "function", function: { name: "choose" } });
    expect(sent.max_completion_tokens).toBe(256);
    expect((seen[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer or-key",
    );

    const low = await preflight(model("low"), env, fake(200, toolCall, seen));
    expect(JSON.parse(String(seen[1]?.init.body)).reasoning).toEqual({ effort: "low" });
    expect(low.warning).toBeUndefined();

    // A custom endpoint: its own key, no OpenRouter fields.
    await preflight(model("local"), env, fake(200, toolCall, seen));
    const custom = JSON.parse(String(seen[2]?.init.body));
    expect(custom.reasoning).toBeUndefined();
    expect((seen[2]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer custom-key",
    );
  });

  it("warns when a model asked to reason reports no reasoning tokens", async () => {
    const usage = (reasoning_tokens: number) => ({
      ...toolCall,
      usage: { ...toolCall.usage, completion_tokens_details: { reasoning_tokens } },
    });
    const none = await preflight(model("low"), env, fake(200, usage(0)));
    expect(none).toMatchObject({ ok: true });
    expect(none.detail).toContain("(0 reasoning)");
    expect(none.warning).toContain("ignoring the setting");
    expect((await preflight(model("low"), env, fake(200, usage(120)))).warning).toBeUndefined();
    expect((await preflight(model("off"), env, fake(200, usage(0)))).warning).toBeUndefined();
  });

  it("fails with the provider's message, a missing tool call, or a cut-off reply", async () => {
    const refused = await preflight(
      model("off"),
      env,
      fake(400, {
        error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." },
      }),
    );
    expect(refused).toMatchObject({ ok: false });
    expect(refused.detail).toBe(
      "HTTP 400: Reasoning is mandatory for this endpoint and cannot be disabled.",
    );
    const text = await preflight(
      model("off"),
      env,
      fake(200, { choices: [{ finish_reason: "stop", message: { content: "end" } }] }),
    );
    expect(text.detail).toContain("without calling the tool");
    const cut = await preflight(
      model("off"),
      env,
      fake(200, { choices: [{ finish_reason: "length", message: {} }] }),
    );
    expect(cut.detail).toContain("raise maxTokens");
    expect((await preflight(model("off"), {}, fake(200, toolCall))).detail).toBe("no API key");
  });

  it("checks only model contestants", async () => {
    const results = await preflightAll(suite.contestants, env, fake(200, toolCall));
    expect(results.map((r) => r.id)).toEqual(["off", "low", "local"]);
  });
});
