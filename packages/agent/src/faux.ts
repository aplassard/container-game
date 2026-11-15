// The scripted faux model (no network): reads the decision id from the prompt, takes the menu the
// loop built for it, and picks with the scripted policy. After an error result it picks again.

import type { AgentLoop, DiePoint } from "./agent.js";
import type { FauxReply, FauxResponder, FauxTurn } from "./durable.js";
import type { Logger } from "./log.js";
import { Rng, scriptedPick } from "./policy.js";

export function decisionIdOf(prompt: string): number | null {
  const match = /^Decision #(\d+)/m.exec(prompt);
  return match ? Number(match[1]) : null;
}

export function scriptedResponder(
  loop: AgentLoop,
  seed: number,
  log?: Logger,
  die?: (point: DiePoint) => void,
): FauxResponder {
  const rng = new Rng(seed);
  return (turn: FauxTurn): FauxReply => {
    const id = decisionIdOf(turn.prompt);
    log?.debug("faux model asked", { decision: id });
    die?.("in-model");
    const entry = id === null ? undefined : loop.menuFor(id);
    if (!entry) return { kind: "text", text: "I have no options to pick from." };
    const pick = scriptedPick(entry.view, entry.decision, entry.menu, rng);
    return { kind: "choose", option: pick.option, params: { ...pick.params } };
  };
}
