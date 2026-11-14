import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Choice, type Decision, type GameState, viewFor } from "@container/engine";
import { AgentLoop, type AgentSettings, DEFAULT_SETTINGS } from "../src/agent.js";
import { createHttpApi } from "../src/api.js";
import { Brain, type FauxResponder } from "../src/durable.js";
import { scriptedResponder } from "../src/faux.js";
import { createLogger, type Logger, silentLogger } from "../src/log.js";
import { buildMenu, expandPick } from "../src/options.js";
import { Rng, scriptedPick } from "../src/policy.js";
import { systemPrompt } from "../src/prompt.js";

export function tempDir(prefix = "agent-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A scripted player for the stub's non-agent seats, through the options layer. */
export function autoplayer(seed: number): (state: GameState, decision: Decision) => Choice {
  const rng = new Rng(seed);
  return (state, decision) => {
    const view = viewFor(state, decision.player);
    const own = view.decisions.find((d) => d.id === decision.id);
    if (!own) throw new Error("no own decision");
    const menu = buildMenu(view, own);
    const pick = scriptedPick(view, own, menu, rng);
    const e = expandPick(menu, pick.option, pick.params);
    return e.ok ? e.choice : menu.fallback;
  };
}

export interface InProcessAgent {
  loop: AgentLoop;
  brain: Brain;
  run(signal: AbortSignal): Promise<"finished" | "stopped">;
  close(): Promise<void>;
}

export async function startAgent(options: {
  url: string;
  token: string;
  dbPath: string;
  settings?: Partial<AgentSettings>;
  respond?: (loop: AgentLoop) => FauxResponder;
  seed?: number;
  log?: Logger;
  maxTurns?: number;
}): Promise<InProcessAgent> {
  const log = options.log ?? silentLogger;
  const api = createHttpApi({ baseUrl: options.url, token: options.token, timeoutMs: 5_000 });
  const settings = { ...DEFAULT_SETTINGS, pollWaitMs: 2_000, ...options.settings };
  const loop = new AgentLoop(api, log, settings);
  const brain = await Brain.open({
    dbPath: options.dbPath,
    log,
    maxTurns: options.maxTurns ?? 3,
    system: () => systemPrompt(loop.scoringCard()),
    onChoose: (d, o, p, s) => loop.choose(d, o, p, s),
    model: {
      kind: "faux",
      respond: options.respond ? options.respond(loop) : scriptedResponder(loop, options.seed ?? 1),
    },
  });
  loop.attach(brain);
  brain.resume();
  return {
    loop,
    brain,
    run: (signal) => loop.run(signal),
    close: () => brain.close(),
  };
}

export function captureLogger(lines: string[], secrets: string[]): Logger {
  return createLogger({ level: "debug", name: "test", secrets, write: (l) => lines.push(l) });
}
