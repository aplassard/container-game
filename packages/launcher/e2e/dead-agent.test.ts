// An agent that stays dead does not stop the game: the server's deadlines play for it. Its turns
// resolve as passes and its bids as $0, recorded `by: "timeout"`.

import { afterAll, expect, it } from "vitest";
import { alive, checkGameDb, playHuman, removeTemps, sleep, startLauncher } from "./harness.js";

afterAll(removeTemps);

const KILL_AT = 3;

it("finishes the game through deadlines when an agent is left down", async () => {
  const launcher = startLauncher([
    "--fake-agents",
    "--players",
    "3",
    "--length",
    "short",
    "--seed",
    process.env.DEAD_SEED ?? "777",
    "--agent-deadline-ms",
    "2500",
    "--agent-margin-ms",
    "300",
    "--agent-max-restarts",
    "0",
  ]);
  try {
    await launcher.url();
    const game = launcher.game();
    const human = game.seats[0];
    if (!human) throw new Error("no human");
    const pid = launcher.run()?.children["agent-2"];
    if (pid === undefined) throw new Error("no agent-2");
    // Killed early, after its first move or so; it is never restarted.
    let steps = 0;
    let killedAt = 0;
    const result = await playHuman(launcher.base, human.token, {
      timeoutMs: 100_000,
      onStep: async () => {
        steps += 1;
        if (steps !== KILL_AT) return;
        process.kill(pid, "SIGKILL");
        killedAt = Date.now();
        await launcher.waitFor(/Dockside Dora \(agent-2\) keeps crashing; left down/);
        await sleep(300);
        expect(launcher.run()?.children["agent-2"]).toBeUndefined();
        expect(alive(pid)).toBe(false);
      },
    });
    expect(killedAt).toBeGreaterThan(0);
    expect(result.state.phase).toBe("finished");
    await launcher.waitFor(/game finished/);
    expect(launcher.out).not.toMatch(/Dockside Dora \(agent-2\) restarted/);
    expect(await launcher.stop()).toBe(0);

    const db = checkGameDb(launcher.dir, game);
    expect(db.open).toBe(0);
    expect(db.resolutions).toBe(db.decisions);
    const dead = db.rows.filter((r) => r.owner === 2);
    // A decision or two may have been answered before the kill; after that, only timeouts.
    const byPlayer = dead.filter((r) => r.resolved_by === "player");
    const timedOut = dead.filter((r) => r.resolved_by === "timeout");
    expect(timedOut.length).toBeGreaterThan(5);
    const kinds = new Set(timedOut.map((r) => r.kind));
    // This seed gives the dead seat turns, delivery bids and a runoff, so no check below is vacuous.
    expect(kinds.has("turn")).toBe(true);
    expect(kinds.has("deliveryBid")).toBe(true);
    expect(kinds.has("runoffBid")).toBe(true);
    for (const r of timedOut) {
      const choice = JSON.parse(r.choice_json) as { kind: string; amount?: number };
      if (r.kind === "turn") expect(choice).toEqual({ kind: "endTurn" });
      if (r.kind === "deliveryBid") expect(choice).toEqual({ kind: "deliveryBid", amount: 0 });
      if (r.kind === "runoffBid") expect(choice).toEqual({ kind: "runoffBid", amount: 0 });
    }
    // The live agent kept playing for itself.
    expect(
      db.rows.filter((r) => r.owner === 1 && r.resolved_by === "player").length,
    ).toBeGreaterThan(5);
    console.log(
      `dead agent: ${db.decisions} decisions; seat 2: ${timedOut.length} timeouts (${[...kinds].join(", ")}), ${byPlayer.length} before the kill; ${Date.now() - killedAt} ms`,
    );
  } catch (error) {
    console.log(launcher.out.slice(-4000));
    throw error;
  } finally {
    await launcher.stop("SIGKILL");
  }
});
