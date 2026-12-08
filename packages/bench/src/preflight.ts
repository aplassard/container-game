// Before any game: one tiny request per model contestant, in the agent's own request shape (the
// forced `choose` tool, the output limit, and on OpenRouter the reasoning field), so that a wrong
// model id, a refused key, a model that cannot turn reasoning off ("Reasoning is mandatory for this
// endpoint"), one without tool calls, or an output limit too small for the model's reasoning shows
// up at once with the provider's own message, rather than as a game of fallbacks. Costs a fraction
// of a cent per model. A model asked to reason that reports no reasoning tokens passes with a
// warning: it may be ignoring the setting (as Anthropic models did with a forced tool).

import {
  CUSTOM_PROVIDER,
  isOpenRouter,
  OPENROUTER_PROVIDER,
  providerPayload,
} from "@container/agent";
import type { Contestant } from "./suite.js";

type ModelContestant = Extract<Contestant, { kind: "model" }>;

export interface PreflightResult {
  id: string;
  ok: boolean;
  /** What went wrong, or what the check cost. */
  detail: string;
  /** Passed, but something looks off. */
  warning?: string;
  ms: number;
}

const PROMPT = [
  { role: "system", content: "You play a board game. Answer by calling the tool choose." },
  {
    role: "user",
    content:
      "Decision #1 (turn). Options:\n- produce: Produce (pay $1 wage)\n- end: End your turn\nCall choose with one option id now.",
  },
];

const TOOL = {
  type: "function",
  function: {
    name: "choose",
    description: "Make your move: pick one option id from the Options list.",
    parameters: {
      type: "object",
      properties: { option: { type: "string" } },
      required: ["option"],
    },
  },
};

function message(json: unknown): string {
  const e = (json as { error?: { message?: unknown } } | null)?.error;
  return typeof e?.message === "string" ? e.message : JSON.stringify(json).slice(0, 300);
}

export async function preflight(
  c: ModelContestant,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<PreflightResult> {
  const started = performance.now();
  const done = (ok: boolean, detail: string, warning?: string): PreflightResult => ({
    id: c.id,
    ok,
    detail,
    ...(warning === undefined ? {} : { warning }),
    ms: Math.round(performance.now() - started),
  });
  const openRouter = isOpenRouter(c.baseUrl);
  const key = openRouter ? env.OPENROUTER_API_KEY : env.CONTAINER_AGENT_CUSTOM_API_KEY;
  if (!key) return done(false, "no API key");
  const body = providerPayload(
    {
      model: c.model,
      messages: PROMPT,
      tools: [TOOL],
      max_completion_tokens: c.maxTokens,
      stream: false,
      ...(openRouter ? { usage: { include: true } } : {}),
    },
    openRouter ? OPENROUTER_PROVIDER : CUSTOM_PROVIDER,
    c.reasoning,
  );
  let res: Response;
  try {
    res = await fetchFn(`${c.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(c.requestTimeoutMs),
    });
  } catch (error) {
    return done(false, `no response: ${error instanceof Error ? error.message : String(error)}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return done(false, `HTTP ${res.status} with a body that is not JSON`);
  }
  if (!res.ok) return done(false, `HTTP ${res.status}: ${message(json)}`);
  const r = json as {
    choices?: {
      finish_reason?: string;
      message?: { tool_calls?: { function?: { name?: string } }[] };
    }[];
    usage?: {
      completion_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
      cost?: number;
    };
    error?: unknown;
  };
  if (r.error) return done(false, message(json));
  const choice = r.choices?.[0];
  const called = choice?.message?.tool_calls?.some((t) => t.function?.name === "choose") ?? false;
  if (!called) {
    const why =
      choice?.finish_reason === "length"
        ? `ran out of its ${c.maxTokens}-token output limit before the tool call: raise maxTokens`
        : `answered without calling the tool (finish_reason ${choice?.finish_reason ?? "none"})`;
    return done(false, why);
  }
  const out = r.usage?.completion_tokens;
  const reasoned = r.usage?.completion_tokens_details?.reasoning_tokens;
  const cost = r.usage?.cost;
  return done(
    true,
    `tool call ok${out === undefined ? "" : `, ${out} output tokens`}${reasoned === undefined ? "" : ` (${reasoned} reasoning)`}${typeof cost === "number" ? `, $${cost.toFixed(6)}` : ""}`,
    c.reasoning !== "off" && reasoned === 0
      ? `no reasoning tokens at reasoning "${c.reasoning}": the model may be ignoring the setting (some models also skip reasoning on an easy question; check the report's reasoning tokens after a game)`
      : undefined,
  );
}

/** Checks every model contestant at once. */
export function preflightAll(
  contestants: readonly Contestant[],
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<PreflightResult[]> {
  return Promise.all(
    contestants
      .filter((c): c is ModelContestant => c.kind === "model")
      .map((c) => preflight(c, env, fetchFn)),
  );
}
