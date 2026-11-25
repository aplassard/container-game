#!/usr/bin/env node
// Live smoke test (NOT part of CI; spends real money): one agent seat played by the real model
// (OpenRouter, OPENROUTER_API_KEY from the environment) against the engine-backed stub server; the
// other seats are scripted. Prints the legal-on-first-try rate, the fallback rate, latency p50/p95,
// tokens and cost per decision, and the total cost.
//
//   npm run build -w @container/agent
//   node packages/agent/scripts/live-smoke.mjs [--decisions 30] [--budget 0.25] [--seed 7] [--model id]
//     [--reasoning off|low|medium|high] [--deadline-ms n] [--bid-window-ms n]
//
// With --reasoning, the output limit and request timeout are the level's defaults (as the agent
// process uses), and the stub's deadline and bid window default to the ones the launcher gives a
// new game at that level (RECOMMENDED_DEADLINES). With reasoning off they stay the stub's own: a
// 90 s deadline and a 500 ms bid window, so sealed bids fall back at once and the run stays fast.
//
// It stops before the estimated spend passes --budget (USD). It never prints the key.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentLoop,
  Brain,
  createHttpApi,
  createLogger,
  DEFAULT_MODEL,
  DEFAULT_PRICES,
  DEFAULT_SETTINGS,
  isReasoningLevel,
  REASONING_DEFAULTS,
  RECOMMENDED_DEADLINES,
  systemPrompt,
} from "../dist/index.js";
import { autoplayer, StubServer } from "../dist/testing/index.js";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const target = Number(arg("decisions", "30"));
const budget = Number(arg("budget", "0.25"));
const seed = Number(arg("seed", "7"));
const modelId = arg("model", DEFAULT_MODEL);
const players = Number(arg("players", "3"));
const reasoning = arg("reasoning", "off");
if (!isReasoningLevel(reasoning)) {
  console.error("--reasoning must be off, low, medium or high");
  process.exit(2);
}
const level = REASONING_DEFAULTS[reasoning];
const recommended = reasoning === "off" ? undefined : RECOMMENDED_DEADLINES[reasoning];
const deadlineMs = Number(arg("deadline-ms", String(recommended?.agentMs ?? 90_000)));
const bidWindowRaw = arg(
  "bid-window-ms",
  recommended === undefined ? undefined : String(Math.min(recommended.bidWindowMs, deadlineMs)),
);
const AGENT = 1;

if (!process.env.OPENROUTER_API_KEY) {
  console.error("OPENROUTER_API_KEY is not set");
  process.exit(2);
}

async function keyUsage() {
  // OpenRouter's own account of this key's spend (USD), to cross-check the estimate.
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    });
    const json = await res.json();
    return typeof json?.data?.usage === "number" ? json.data.usage : null;
  } catch {
    return null;
  }
}

const stub = new StubServer({
  config: { players, length: "standard", seed },
  agentSeats: [AGENT],
  deadlineMs,
  ...(bidWindowRaw === undefined ? {} : { bidWindowMs: Number(bidWindowRaw) }),
  autoplay: autoplayer(seed + 1),
  autoplayDelayMs: 0,
});
await stub.start();

const lines = [];
const log = createLogger({
  level: process.argv.includes("--verbose") ? "debug" : "warn",
  name: "smoke",
  secrets: [stub.tokens[AGENT], process.env.OPENROUTER_API_KEY],
  write: (l) => {
    lines.push(l);
    if (process.argv.includes("--verbose")) process.stderr.write(l);
  },
});
const api = createHttpApi({ baseUrl: stub.url, token: stub.tokens[AGENT] });
const loop = new AgentLoop(api, log, { ...DEFAULT_SETTINGS, noDeadlineMs: level.noDeadlineMs });
const dir = mkdtempSync(join(tmpdir(), "live-smoke-"));
const brain = await Brain.open({
  dbPath: join(dir, "agent.sqlite"),
  log,
  maxTurns: 3,
  system: () => systemPrompt(loop.scoringCard()),
  onChoose: (d, o, p, s) => loop.choose(d, o, p, s),
  model: {
    kind: "openrouter",
    modelId,
    baseUrl: "https://openrouter.ai/api/v1",
    reasoning,
    maxTokens: level.maxTokens,
    prices: DEFAULT_PRICES,
    requestTimeoutMs: level.requestTimeoutMs,
  },
});
loop.attach(brain);

const before = await keyUsage();
const controller = new AbortController();
const run = loop.run(controller.signal);
let stopReason = "target reached";
for (;;) {
  await new Promise((r) => setTimeout(r, 250));
  const asked = loop.records.filter((r) => r.by !== "direct").length;
  const usage = await brain.usage();
  if (asked >= target) break;
  if (usage.cost >= budget * 0.9) {
    stopReason = `budget guard at $${usage.cost.toFixed(4)}`;
    break;
  }
  if (stub.state.phase === "finished") {
    stopReason = "game finished";
    break;
  }
}
controller.abort();
await run.catch(() => {});
const usage = await brain.usage();
await brain.close();
await stub.stop();
rmSync(dir, { recursive: true, force: true });
const after = await keyUsage();

const asked = loop.records.filter((r) => r.by !== "direct");
const pct = (n) => `${((100 * n) / Math.max(1, asked.length)).toFixed(0)}%`;
const ms = asked.map((r) => r.ms).sort((a, b) => a - b);
const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] ?? 0;
const byModel = asked.filter((r) => r.by === "model");
const firstTry = byModel.filter((r) => r.invalid === 0 && r.attempts === 1);
const options = {};
for (const r of byModel) {
  const key = (r.option ?? "?")
    .replace(/-P\d+/, "-P")
    .replace(/-(red|yellow|green|blue|white)$/, "");
  options[key] = (options[key] ?? 0) + 1;
}
const result = {
  model: modelId,
  reasoning,
  deadlineMs,
  stop: stopReason,
  decisionsAskedToModel: asked.length,
  resolvedByModel: pct(byModel.length),
  legalOnFirstTry: pct(firstTry.length),
  fallback: pct(asked.filter((r) => r.by === "fallback").length),
  elsewhere: asked.filter((r) => r.by === "elsewhere").length,
  latencyMs: { p50: q(0.5), p95: q(0.95), max: ms[ms.length - 1] ?? 0 },
  tokens: {
    input: usage.input,
    output: usage.output,
    reasoning: usage.reasoning,
    cacheRead: usage.cacheRead,
  },
  tokensPerDecision: {
    input: Math.round(usage.input / Math.max(1, asked.length)),
    output: Math.round(usage.output / Math.max(1, asked.length)),
    reasoning: Math.round(usage.reasoning / Math.max(1, asked.length)),
  },
  costEstimateUsd: Number(usage.cost.toFixed(5)),
  costPerDecisionUsd: Number((usage.cost / Math.max(1, asked.length)).toFixed(6)),
  openRouterKeyUsageDeltaUsd:
    before !== null && after !== null ? Number((after - before).toFixed(5)) : null,
  optionsChosen: options,
  warnings: lines.filter((l) => l.includes('"level":"warn"') || l.includes('"level":"error"'))
    .length,
};
console.log(JSON.stringify(result, null, 2));
