// The launcher's side of the agents' reasoning levels that needs no processes: the banner's
// warnings (only when the model plays), and the deadline table it shares with the agent package.

import { describe, expect, it } from "vitest";
import {
  REASONING_DEFAULTS as AGENT_REASONING_DEFAULTS,
  REASONING_LEVELS as AGENT_REASONING_LEVELS,
  RECOMMENDED_DEADLINES,
} from "../../agent/src/reasoning.js";
import {
  AGENT_DEFAULT_MARGIN_MS,
  createGameFile,
  parseOptions,
  REASONING_DEADLINES,
  REASONING_LEVELS,
} from "../src/config.js";
import { reasoningNotes } from "../src/launcher.js";

describe("the banner's reasoning notes", () => {
  const game = (argv: string[]) => createGameFile(parseOptions(argv));

  it("warn about short deadlines only when the language model plays", () => {
    const short = game(["--agent-reasoning", "high", "--agent-deadline-ms", "60000"]);
    const live = reasoningNotes(short, true);
    expect(live).toContain(
      "  !! Note: the agent deadline (60 s) is short for reasoning high; 240 s or more is recommended.",
    );
    expect(live).toContain(
      "  !! Note: the bid window (60 s) is short for reasoning high; 180 s or more is recommended.",
    );
    expect(live.join("\n")).toMatch(/fall back to a pass or a \$0 bid more often/);
    // The scripted stand-ins answer at once, whatever the level.
    expect(reasoningNotes(short, false)).toEqual([]);
  });

  it("say nothing for the level's own defaults, or with reasoning off", () => {
    expect(reasoningNotes(game(["--agent-reasoning", "high"]), true)).toEqual([]);
    expect(reasoningNotes(game(["--agent-deadline-ms", "5000"]), true)).toEqual([]);
  });
});

describe("the deadline table shared with packages/agent", () => {
  it("matches the agent's copy, and the agent's thinking time is the deadline less its margin", () => {
    expect([...REASONING_LEVELS]).toEqual([...AGENT_REASONING_LEVELS]);
    expect(REASONING_DEADLINES).toEqual(RECOMMENDED_DEADLINES);
    for (const level of ["low", "medium", "high"] as const) {
      const thinking = REASONING_DEADLINES[level].agentMs - AGENT_DEFAULT_MARGIN_MS;
      expect(AGENT_REASONING_DEFAULTS[level].noDeadlineMs).toBe(thinking);
      expect(AGENT_REASONING_DEFAULTS[level].requestTimeoutMs).toBe(thinking);
    }
  });
});
