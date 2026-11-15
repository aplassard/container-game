import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentLoop, type AgentSettings, DEFAULT_SETTINGS } from "../src/agent.js";
import { createHttpApi } from "../src/api.js";
import { Brain, type FauxResponder } from "../src/durable.js";
import { scriptedResponder } from "../src/faux.js";
import { createLogger, type Logger, silentLogger } from "../src/log.js";
import { systemPrompt } from "../src/prompt.js";

const created: string[] = [];

export function tempDir(prefix = "agent-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Removes every directory `tempDir` made (test/setup.ts runs it after each file). */
export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export { autoplayer } from "../src/testing/autoplay.js";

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
