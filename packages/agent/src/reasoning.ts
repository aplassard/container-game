// The model's reasoning level (`--reasoning`, CONTAINER_AGENT_REASONING) and the request defaults
// that suit each level.
//
// `off` is today's behaviour: OpenRouter is asked not to reason, the answer is one short tool call,
// so 256 output tokens are plenty. With reasoning on, the hidden reasoning tokens count toward the
// same output limit (pi-ai sends the model's `maxTokens` as `max_completion_tokens`), and a reply
// cut off by that limit has no tool call at all: the attempt is lost and paid for. So each level
// gets a limit with room for its reasoning plus the call. Explicit `--max-tokens`,
// CONTAINER_AGENT_MAX_TOKENS and CONTAINER_AGENT_REQUEST_TIMEOUT_MS still win.
//
// The request timeout does NOT bound a streamed reply. pi-ai passes it to the openai SDK (7.19.0)
// as `timeout`, which for a stream only covers the wait for the response headers: the SDK clears
// its timer once they arrive and never times the body. A reasoning stream that runs long is ended
// only by the agent's own fallback before the decision's deadline (AgentLoop: `ask` with the time
// left), or by a missing deadline's `noDeadlineMs`. The per-level timeouts are kept generous so
// they never cut a slow start short; they are not a thinking-time budget. (No hard per-request cap
// is added: it would have to wrap the provider's fetch, and a cap tighter than the fallback would
// only add a doomed retry, see the README.)
//
// Measured on the default model at `high`, with a 16000-token limit: about 6.3k output tokens per
// decision, p50 23 s in a full game (28 s in a 5-decision smoke run), p95 159 s. `low` and `medium`
// are scaled from that, not measured.

export const REASONING_LEVELS = ["off", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface ReasoningDefaults {
  /** The request's output limit (reasoning tokens included). */
  maxTokens: number;
  /** One model request's wait for the response to start (not a cap on the streamed reply). */
  requestTimeoutMs: number;
  /** Thinking time for a decision without a deadline (agent decisions normally have one). */
  noDeadlineMs: number;
}

/**
 * Per level. With reasoning on, `noDeadlineMs` (and the generous `requestTimeoutMs`) is the thinking
 * time the launcher's recommended agent deadline for the level leaves after the 10 s fallback
 * margin: keep it in step with RECOMMENDED_DEADLINES below (a launcher test checks both).
 */
export const REASONING_DEFAULTS: Readonly<Record<ReasoningLevel, ReasoningDefaults>> = {
  off: { maxTokens: 256, requestTimeoutMs: 30_000, noDeadlineMs: 60_000 },
  low: { maxTokens: 8_000, requestTimeoutMs: 110_000, noDeadlineMs: 110_000 },
  medium: { maxTokens: 12_000, requestTimeoutMs: 170_000, noDeadlineMs: 170_000 },
  high: { maxTokens: 16_000, requestTimeoutMs: 230_000, noDeadlineMs: 230_000 },
};

/**
 * The deadlines a new game gets at each level unless given: the agent deadline and the sealed-round
 * bid window. The launcher holds its own copy, REASONING_DEADLINES in
 * packages/launcher/src/config.ts (it does not depend on this package at run time); the two must
 * match, which packages/launcher/test/config.test.ts checks. The live smoke test uses these.
 */
export const RECOMMENDED_DEADLINES: Readonly<
  Record<Exclude<ReasoningLevel, "off">, { agentMs: number; bidWindowMs: number }>
> = {
  low: { agentMs: 120_000, bidWindowMs: 90_000 },
  medium: { agentMs: 180_000, bidWindowMs: 150_000 },
  high: { agentMs: 240_000, bidWindowMs: 180_000 },
};

/** Below this output limit, reasoning is likely to use it all up before the tool call. */
export const MIN_REASONING_MAX_TOKENS = 2_048;

export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}
