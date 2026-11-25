// --agent-reasoning through the real launcher with the scripted stand-ins: the level is shown in
// the banner, stored in game.json, passed to every agent process (which logs that the scripted
// model ignores it), and kept by --resume. The deadline warnings are for the language model only,
// so these short deadlines draw none here.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { environOf, sleep, startLauncher } from "./harness.js";

const ARGS = ["--fake-agents", "--length", "short", "--agent-reasoning", "low"];

async function agentStarted(dir: string, seat: number): Promise<Record<string, unknown>> {
  const path = join(dir, `agent-${seat}.log`);
  const end = Date.now() + 30_000;
  for (;;) {
    const line = existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .find((l) => l.includes('"msg":"agent started"'))
      : undefined;
    if (line) return JSON.parse(line) as Record<string, unknown>;
    if (Date.now() > end) throw new Error(`no "agent started" line in ${path}`);
    await sleep(50);
  }
}

it("passes the level to the agents, shows it, and keeps it on resume", async () => {
  const first = startLauncher([...ARGS, "--agent-deadline-ms", "4000"]);
  let second: ReturnType<typeof startLauncher> | null = null;
  try {
    await first.url();
    expect(first.out).toMatch(/│ {2}Reasoning: {2}low \(unused by the scripted stand-ins\)\n/);
    expect(first.out).not.toContain("!! Note");
    const game = JSON.parse(readFileSync(join(first.dir, "game.json"), "utf8")) as {
      agents?: unknown;
      deadlines: unknown;
    };
    expect(game.agents).toEqual({ reasoning: "low" });
    // The explicit agent deadline is kept; the level's bid window never exceeds it.
    expect(game.deadlines).toEqual({ agentMs: 4000, humanMs: null, bidWindowMs: 4000 });
    for (const seat of [1, 2]) {
      expect(environOf(first.run()?.children[`agent-${seat}`] ?? 0).CONTAINER_AGENT_REASONING).toBe(
        "low",
      );
      expect(await agentStarted(first.dir, seat)).toMatchObject({
        model: "faux",
        reasoning: "off (faux)",
      });
    }
    expect(await first.stop("SIGINT")).toBe(0);

    second = startLauncher(["--fake-agents"], { dir: first.dir, resume: true });
    await second.url();
    expect(second.out).toMatch(/Resumed: 3 players, short length/);
    expect(second.out).toMatch(/│ {2}Reasoning: {2}low \(unused by the scripted stand-ins\)\n/);
    expect(environOf(second.run()?.children["agent-1"] ?? 0).CONTAINER_AGENT_REASONING).toBe("low");
    expect(await second.stop("SIGINT")).toBe(0);
  } finally {
    await first.stop("SIGKILL");
    await second?.stop("SIGKILL");
  }
});
