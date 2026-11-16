// A scripted player for stub seats that no agent process drives, through the options layer.

import { type Choice, type Decision, type GameState, viewFor } from "@container/engine";
import { buildMenu, expandPick } from "../options.js";
import { Rng, scriptedPick } from "../policy.js";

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
