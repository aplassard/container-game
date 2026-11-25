// Configuration from the environment (set by the launcher) and command-line flags (which win).

import { type AgentSettings, DEFAULT_SETTINGS, type DiePoint } from "./agent.js";
import { isOpenRouter, type ModelPrices } from "./durable.js";
import { type Level, parseLevel } from "./log.js";
import { isReasoningLevel, REASONING_DEFAULTS, type ReasoningLevel } from "./reasoning.js";

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
/** USD per million tokens for the default model (OpenRouter public pricing, 2026-11). */
export const DEFAULT_PRICES: ModelPrices = { input: 0.038, output: 0.5, cacheRead: 0.01 };

export interface AgentConfig {
  serverUrl: string;
  token: string;
  dbPath: string;
  name: string;
  faux: boolean;
  fauxSeed: number;
  modelId: string;
  baseUrl: string;
  /** OpenRouter's reasoning effort; `off` asks it not to reason (the default). */
  reasoning: ReasoningLevel;
  /** The output limit, reasoning tokens included (default: the reasoning level's). */
  maxTokens: number;
  requestTimeoutMs: number;
  logLevel: Level;
  settings: AgentSettings;
  /** Test only: SIGKILL self at the n-th time `point` is reached. */
  dieAt: { point: DiePoint; n: number } | null;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const DIE_POINTS: readonly DiePoint[] = [
  "before-model",
  "in-model",
  "tool-before-post",
  "tool-after-post",
  "after-run",
  "between-decisions",
  "long-poll",
];

function flags(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq > 0) out.set(arg.slice(2, eq), arg.slice(eq + 1));
    else if (argv[i + 1] !== undefined && !(argv[i + 1] ?? "").startsWith("--"))
      out.set(arg.slice(2), argv[++i] ?? "");
    else out.set(arg.slice(2), "true");
  }
  return out;
}

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0)
    throw new ConfigError(`${name} must be a non-negative integer`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv, argv: readonly string[]): AgentConfig {
  const f = flags(argv);
  const need = (name: string): string => {
    const v = env[name];
    if (!v) throw new ConfigError(`${name} is not set`);
    return v;
  };
  const faux = f.get("faux") === "true" || env.CONTAINER_AGENT_FAUX === "1";
  const baseUrl = f.get("base-url") ?? env.CONTAINER_AGENT_BASE_URL ?? DEFAULT_BASE_URL;
  const allowCustom =
    f.get("allow-custom-base-url") === "true" || env.CONTAINER_AGENT_ALLOW_CUSTOM_BASE_URL === "1";
  // `--reasoning=` or an empty CONTAINER_AGENT_REASONING is refused, not taken for "off".
  const reasoning = f.get("reasoning") ?? env.CONTAINER_AGENT_REASONING ?? "off";
  if (!isReasoningLevel(reasoning)) {
    throw new ConfigError(
      "--reasoning (CONTAINER_AGENT_REASONING) must be off, low, medium or high",
    );
  }
  const levelDefaults = REASONING_DEFAULTS[reasoning];
  if (!faux) {
    if (!isOpenRouter(baseUrl)) {
      // OPENROUTER_API_KEY must never go to another host; a mock endpoint is opt-in and uses its
      // own key variable.
      if (!allowCustom) {
        throw new ConfigError(
          "the model base URL must be https://openrouter.ai/...; pass --allow-custom-base-url (CONTAINER_AGENT_ALLOW_CUSTOM_BASE_URL=1) for another OpenAI-compatible endpoint, which then uses CONTAINER_AGENT_CUSTOM_API_KEY",
        );
      }
      if (!env.CONTAINER_AGENT_CUSTOM_API_KEY) {
        throw new ConfigError("CONTAINER_AGENT_CUSTOM_API_KEY is not set for the custom base URL");
      }
      // `reasoning: { effort }` is OpenRouter's own request field, and a custom endpoint gets none
      // of those; other endpoints spell reasoning differently, if at all.
      if (reasoning !== "off") {
        throw new ConfigError(
          "--reasoning (CONTAINER_AGENT_REASONING) is only supported on OpenRouter; a custom base URL needs --reasoning off",
        );
      }
    } else if (!env.OPENROUTER_API_KEY) {
      throw new ConfigError(
        "OPENROUTER_API_KEY is not set; run with --faux (CONTAINER_AGENT_FAUX=1) for the scripted model",
      );
    }
  }
  let dieAt: AgentConfig["dieAt"] = null;
  const die = env.CONTAINER_AGENT_TEST_DIE_AT;
  if (die) {
    const [point, n] = die.split(":");
    if (!DIE_POINTS.includes(point as DiePoint))
      throw new ConfigError(`unknown CONTAINER_AGENT_TEST_DIE_AT point ${point}`);
    dieAt = { point: point as DiePoint, n: int(n, 1, "CONTAINER_AGENT_TEST_DIE_AT count") };
  }
  return {
    serverUrl: need("CONTAINER_SERVER_URL"),
    token: need("CONTAINER_PLAYER_TOKEN"),
    dbPath: need("CONTAINER_AGENT_DB"),
    name: env.CONTAINER_AGENT_NAME ?? "agent",
    faux,
    fauxSeed: int(f.get("faux-seed") ?? env.CONTAINER_AGENT_FAUX_SEED, 1, "faux seed"),
    modelId: f.get("model") ?? env.CONTAINER_AGENT_MODEL ?? DEFAULT_MODEL,
    baseUrl,
    reasoning,
    maxTokens: int(
      f.get("max-tokens") ?? env.CONTAINER_AGENT_MAX_TOKENS,
      levelDefaults.maxTokens,
      "max tokens",
    ),
    requestTimeoutMs: int(
      env.CONTAINER_AGENT_REQUEST_TIMEOUT_MS,
      levelDefaults.requestTimeoutMs,
      "request timeout",
    ),
    logLevel: parseLevel(f.get("log-level") ?? env.CONTAINER_AGENT_LOG_LEVEL),
    settings: {
      ...DEFAULT_SETTINGS,
      marginMs: int(
        f.get("margin-ms") ?? env.CONTAINER_AGENT_MARGIN_MS,
        DEFAULT_SETTINGS.marginMs,
        "margin",
      ),
      maxAttempts: Math.max(
        1,
        int(
          f.get("max-attempts") ?? env.CONTAINER_AGENT_MAX_ATTEMPTS,
          DEFAULT_SETTINGS.maxAttempts,
          "max attempts",
        ),
      ),
      noDeadlineMs: int(
        env.CONTAINER_AGENT_NO_DEADLINE_MS,
        levelDefaults.noDeadlineMs,
        "no-deadline think time",
      ),
      pollWaitMs: int(env.CONTAINER_AGENT_POLL_WAIT_MS, DEFAULT_SETTINGS.pollWaitMs, "poll wait"),
      watchMs: int(env.CONTAINER_AGENT_WATCH_MS, DEFAULT_SETTINGS.watchMs, "watch interval"),
    },
    dieAt,
  };
}
