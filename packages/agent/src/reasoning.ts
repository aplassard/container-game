// The model's reasoning level (`--reasoning`, CONTAINER_AGENT_REASONING) and the request defaults
// that suit each level.
//
// `off` is today's behaviour: OpenRouter is asked not to reason, the answer is one short tool call,
// so 256 output tokens and a 30 s request timeout are plenty. With reasoning on, the hidden
// reasoning tokens count toward the same output limit (pi-ai sends the model's `maxTokens` as
// `max_completion_tokens`), and a reply cut off by that limit has no tool call at all: the attempt
// is lost and paid for. So each level gets a limit with room for its reasoning plus the call, and a
// request timeout of the thinking time its recommended deadline leaves (the launcher's defaults
// for that level, minus the agent's 10 s fallback margin). Explicit `--max-tokens`,
// CONTAINER_AGENT_MAX_TOKENS and CONTAINER_AGENT_REQUEST_TIMEOUT_MS still win.
//
// Measured on the default model at `high`, with a 16000-token limit: about 6.3k output tokens per
// decision, p50 23-28 s, p95 159 s. `low` and `medium` are scaled from that, not measured.

export const REASONING_LEVELS = ["off", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface ReasoningDefaults {
  /** The request's output limit (reasoning tokens included). */
  maxTokens: number;
  /** One model request's timeout. */
  requestTimeoutMs: number;
  /** Thinking time for a decision without a deadline (agent decisions normally have one). */
  noDeadlineMs: number;
}

export const REASONING_DEFAULTS: Readonly<Record<ReasoningLevel, ReasoningDefaults>> = {
  off: { maxTokens: 256, requestTimeoutMs: 30_000, noDeadlineMs: 60_000 },
  low: { maxTokens: 8_000, requestTimeoutMs: 110_000, noDeadlineMs: 110_000 },
  medium: { maxTokens: 12_000, requestTimeoutMs: 170_000, noDeadlineMs: 170_000 },
  high: { maxTokens: 16_000, requestTimeoutMs: 230_000, noDeadlineMs: 230_000 },
};

/** Below this output limit, reasoning is likely to use it all up before the tool call. */
export const MIN_REASONING_MAX_TOKENS = 2_048;

export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}
