// Killing processes mid-game never duplicates an action or sticks the game: agents and the server
// are SIGKILLed again and again while the scripted human (pacing the game) plays; the launcher
// restarts them, the game still reaches final scoring, and every decision was resolved once.

import type { SeatState } from "@container/server";
import { expect, it } from "vitest";
import { alive, catchesSigterm, checkGameDb, playHuman, startLauncher } from "./harness.js";

it("survives repeated SIGKILLs of agents and the server", async () => {
  const launcher = startLauncher([
    "--fake-agents",
    "--length",
    "short",
    "--seed",
    "4242",
    "--agent-deadline-ms",
    "3000",
    "--agent-margin-ms",
    "300",
    "--agent-max-restarts",
    "1000",
  ]);
  try {
    await launcher.url();
    const game = launcher.game();
    const human = game.seats[0];
    if (!human) throw new Error("no human");
    const kills = { agent: 0, server: 0, term: 0 };
    let steps = 0;
    let seatTurn = 1;
    /** Pids sent a SIGTERM: they must exit 0 by themselves, not be SIGKILLed meanwhile. */
    const termed = new Set<number>();
    const kill = (name: string, signal: NodeJS.Signals = "SIGKILL"): boolean => {
      const pid = launcher.run()?.children[name];
      if (pid === undefined || !alive(pid) || termed.has(pid)) return false;
      // An agent that is still starting (restarted after an earlier kill) has no SIGTERM handler
      // yet and would die of the signal instead of exiting 0: wait until it is running.
      if (signal === "SIGTERM" && !catchesSigterm(pid)) return false;
      if (signal === "SIGTERM") termed.add(pid);
      process.kill(pid, signal);
      return true;
    };
    /** The two SIGTERMs, each due from its step on and sent once its agent is running. */
    const terms = [
      { from: 15, agent: "agent-1", sent: false },
      { from: 25, agent: "agent-2", sent: false },
    ];
    const onStep = (state: SeatState): void => {
      if (state.phase !== "playing") return;
      steps += 1;
      // The server: twice, early and in the middle of the game.
      if ((steps === 8 && kills.server === 0) || (steps === 30 && kills.server === 1)) {
        if (kill("server")) kills.server += 1;
      }
      // A plain `kill` (SIGTERM): the agent exits 0, but the game is not over, so it comes back.
      // The target may still be restarting after a SIGKILL: then it is tried again next step.
      for (const term of terms) {
        if (!term.sent && steps >= term.from && kill(term.agent, "SIGTERM")) {
          term.sent = true;
          kills.term += 1;
        }
      }
      // An agent every few steps, alternating, a bounded number of times: each restart backs
      // off longer (250 ms, 500 ms, ...), and agents that are always down only ever pass.
      if (steps % 4 === 2 && kills.agent < 10) {
        seatTurn = seatTurn === 1 ? 2 : 1;
        if (kill(`agent-${seatTurn}`)) kills.agent += 1;
      }
    };
    const result = await playHuman(launcher.base, human.token, {
      paceMs: 120,
      onStep,
      timeoutMs: 100_000,
    });
    expect(result.state.phase).toBe("finished");
    expect(result.gameIds.size).toBe(1);
    // The kills landed while the game was being played, and the launcher restarted them.
    expect(kills.server).toBe(2);
    expect(kills.agent).toBeGreaterThanOrEqual(6);
    expect(kills.term).toBe(2);
    await launcher.waitFor(/game finished/);
    const serverRestarts = launcher.out.match(/server restarted/g)?.length ?? 0;
    const agentRestarts = launcher.out.match(/\(agent-\d\) restarted/g)?.length ?? 0;
    expect(serverRestarts).toBe(2);
    expect(agentRestarts).toBeGreaterThanOrEqual(kills.agent + kills.term - 2);
    expect(launcher.out.match(/stopped \(exit 0\); restarting/g)?.length ?? 0).toBe(2);
    expect(await launcher.stop()).toBe(0);

    const db = checkGameDb(launcher.dir, game);
    expect(db.open).toBe(0);
    expect(db.resolutions).toBe(db.decisions);
    expect(db.distinctResolved).toBe(db.decisions);
    expect(db.mismatched).toBe(0);
    console.log(
      `chaos: ${db.decisions} decisions, kills ${JSON.stringify(kills)}, restarts server ${serverRestarts} agents ${agentRestarts}, human retries ${result.retries}, timeouts ${db.rows.filter((r) => r.resolved_by === "timeout").length}`,
    );
  } catch (error) {
    console.log(launcher.out.slice(-4000));
    throw error;
  } finally {
    await launcher.stop("SIGKILL");
  }
});
