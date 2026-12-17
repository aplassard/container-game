// Child environments, built from allowlists (never by spreading process.env).
//
// The server reads no environment variable, so it gets only the basics a Node process needs. An
// agent gets its own seat's connection details and, when it plays with the model, the API key
// plus the proxy and CA settings the network may need. Nothing else: not the game file, the
// server's database, the seed, or another seat's token.

import type { ReasoningLevel } from "./config.js";

export type Env = Readonly<Record<string, string>>;

/** What any Node child needs to run at all. */
export const BASE_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "TZ", "SYSTEMROOT"] as const;

/** Outbound network settings an agent may need to reach the model provider. */
export const NETWORK_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "NODE_OPTIONS",
  "NODE_USE_ENV_PROXY",
] as const;

function pick(parent: NodeJS.ProcessEnv, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = parent[key];
    if (typeof value === "string" && value !== "") out[key] = value;
  }
  return out;
}

export function serverEnv(parent: NodeJS.ProcessEnv): Env {
  return pick(parent, BASE_KEYS);
}

export interface AgentSeatEnv {
  serverUrl: string;
  token: string;
  dbPath: string;
  name: string;
  /** Plays with the model (passes OPENROUTER_API_KEY) rather than the scripted stand-in. */
  live: boolean;
  model?: string;
  /** CONTAINER_AGENT_MARGIN_MS; null leaves the agent's default. */
  marginMs: number | null;
  /** CONTAINER_AGENT_REASONING; "off" (the agent's default) is not passed. */
  reasoning: ReasoningLevel;
}

/** Hosts an agent must always reach directly: the game server is local, and its token never
 * goes through a proxy. */
export const LOCAL_HOSTS = ["127.0.0.1", "localhost"] as const;

function withLocal(list: string | undefined): string {
  const entries = (list ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter((h) => h !== "");
  for (const host of LOCAL_HOSTS) if (!entries.includes(host)) entries.push(host);
  return entries.join(",");
}

export function botEnv(
  parent: NodeJS.ProcessEnv,
  seat: Pick<AgentSeatEnv, "serverUrl" | "token" | "name">,
): Env {
  return {
    ...pick(parent, BASE_KEYS),
    CONTAINER_SERVER_URL: seat.serverUrl,
    CONTAINER_PLAYER_TOKEN: seat.token,
    CONTAINER_AGENT_NAME: seat.name,
  };
}

export function agentEnv(parent: NodeJS.ProcessEnv, seat: AgentSeatEnv): Env {
  const env: Record<string, string> = {
    ...botEnv(parent, seat),
    ...pick(parent, NETWORK_KEYS),
    NO_PROXY: withLocal(parent.NO_PROXY ?? parent.no_proxy),
    no_proxy: withLocal(parent.no_proxy ?? parent.NO_PROXY),
    CONTAINER_AGENT_DB: seat.dbPath,
  };
  if (seat.marginMs !== null) env.CONTAINER_AGENT_MARGIN_MS = String(seat.marginMs);
  if (seat.reasoning !== "off") env.CONTAINER_AGENT_REASONING = seat.reasoning;
  if (seat.live) {
    const key = parent.OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY is not set");
    env.OPENROUTER_API_KEY = key;
    if (seat.model) env.CONTAINER_AGENT_MODEL = seat.model;
  }
  // The scripted stand-in is selected by the agent's --faux flag, not by the environment.
  return env;
}
