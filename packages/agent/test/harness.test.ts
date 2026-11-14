// The agent with the Pi Durable harness and scripted faux models that misbehave in different ways,
// against the engine-backed stub (seat 1 is the agent; seats 0 and 2 are played in-process).

import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentLoop } from "../src/agent.js";
import { sleep } from "../src/api.js";
import type { FauxResponder, FauxTurn } from "../src/durable.js";
import { decisionIdOf, scriptedResponder } from "../src/faux.js";
import { type StubOptions, StubServer } from "../src/testing/stub-server.js";
import { autoplayer, type InProcessAgent, startAgent, tempDir } from "./helpers.js";

const AGENT = 1;
let cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(
  respond: (loop: AgentLoop) => FauxResponder,
  options: Partial<StubOptions> & { settings?: Parameters<typeof startAgent>[0]["settings"] } = {},
): Promise<{
  stub: StubServer;
  agent: InProcessAgent;
  controller: AbortController;
  done: Promise<string>;
}> {
  const stub = new StubServer({
    config: { players: 3, length: "short", seed: 5 },
    agentSeats: [AGENT],
    deadlineMs: 20_000,
    autoplay: autoplayer(9),
    ...options,
  });
  await stub.start();
  const agent = await startAgent({
    url: stub.url,
    token: stub.tokens[AGENT] ?? "",
    dbPath: join(tempDir(), "agent.sqlite"),
    respond,
    settings: { marginMs: 1_000, ...options.settings },
  });
  const controller = new AbortController();
  const done = agent.run(controller.signal);
  cleanup.push(async () => {
    controller.abort();
    await done.catch(() => {});
    await agent.close();
    await stub.stop();
  });
  return { stub, agent, controller, done };
}

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}

/** Misbehaves on the first turn of each of the first `n` decisions, then plays properly. */
function firstTurns(
  loop: AgentLoop,
  n: number,
  bad: (turn: FauxTurn) => ReturnType<FauxResponder>,
): FauxResponder {
  const good = scriptedResponder(loop, 3);
  const seen = new Set<number>();
  return (turn) => {
    const id = decisionIdOf(turn.prompt) ?? -1;
    if (!seen.has(id) && seen.size < n && turn.toolResults.length === 0) {
      seen.add(id);
      return bad(turn);
    }
    return good(turn);
  };
}

function atMostOnce(stub: StubServer): void {
  const accepted = stub.submissions.filter((s) => s.status === "accepted").map((s) => s.decisionId);
  expect(new Set(accepted).size).toBe(accepted.length);
  expect(stub.submissions.filter((s) => s.status === "not_owner")).toEqual([]);
}

describe("agent with faux models", () => {
  it("a model that calls choose correctly resolves its decisions itself", async () => {
    const { stub, agent } = await setup((loop) => scriptedResponder(loop, 2));
    await until(() => agent.loop.records.length >= 10);
    expect(agent.loop.records.every((r) => r.by === "model" || r.by === "direct")).toBe(true);
    expect(agent.loop.records.some((r) => r.by === "model")).toBe(true);
    atMostOnce(stub);
  });

  it("an unknown option first: the tool explains, the model picks again within the same run", async () => {
    const { stub, agent } = await setup((loop) =>
      firstTurns(loop, 3, () => ({ kind: "choose", option: "win-the-game", params: {} })),
    );
    await until(() => agent.loop.records.filter((r) => r.by === "model").length >= 3);
    const fixed = agent.loop.records.filter((r) => r.invalid > 0);
    expect(fixed.length).toBeGreaterThan(0);
    expect(fixed.every((r) => r.by === "model" && r.attempts === 1)).toBe(true);
    atMostOnce(stub);
  });

  it("no tool call first: the loop nudges with a second input and the model then moves", async () => {
    const { stub, agent } = await setup((loop) =>
      firstTurns(loop, 2, () => ({ kind: "text", text: "I think I will wait." })),
    );
    await until(() => agent.loop.records.filter((r) => r.attempts >= 2).length >= 2);
    const nudged = agent.loop.records.filter((r) => r.attempts >= 2);
    expect(nudged.every((r) => r.by === "model")).toBe(true);
    atMostOnce(stub);
  });

  it("malformed tool arguments first: the harness rejects them and the model retries", async () => {
    const { stub, agent } = await setup((loop) =>
      firstTurns(loop, 2, () => ({
        kind: "raw",
        message: fauxAssistantMessage([fauxToolCall("choose", { opt: 7 } as never)], {
          stopReason: "toolUse",
        }),
      })),
    );
    await until(() => agent.loop.records.filter((r) => r.by === "model").length >= 4);
    expect(agent.loop.records.filter((r) => r.by === "fallback")).toEqual([]);
    atMostOnce(stub);
  });

  it("a model that throws degrades to the fallback, never a crash loop", async () => {
    const { stub, agent } = await setup(() => () => {
      throw new Error("provider exploded");
    });
    await until(() => agent.loop.records.filter((r) => r.by === "fallback").length >= 3);
    expect(agent.loop.records.every((r) => r.by === "fallback" || r.by === "direct")).toBe(true);
    // Fallbacks are accepted by the server, not timeouts.
    expect([...stub.resolutions.values()].filter((r) => r.by === "timeout")).toEqual([]);
    atMostOnce(stub);
  });

  it("a model that stalls past the margin: the agent submits the default before the deadline", async () => {
    const { stub, agent } = await setup(
      () => async (turn) => {
        await sleep(30_000, turn.signal);
        return { kind: "text", text: "too late" };
      },
      { deadlineMs: 2_500, settings: { marginMs: 1_000 } },
    );
    await until(() => agent.loop.records.filter((r) => r.by === "fallback").length >= 2);
    const fallbacks = agent.loop.records.filter((r) => r.by === "fallback");
    for (const r of fallbacks) expect(r.ms).toBeLessThan(2_400);
    expect([...stub.resolutions.values()].filter((r) => r.by === "timeout")).toEqual([]);
    atMostOnce(stub);
  });

  it("the server rejects a move: the reason goes back to the model, which picks again", async () => {
    let rejected = 0;
    const { stub, agent } = await setup((loop) => scriptedResponder(loop, 4), {
      forceReject: (_id, seat) => seat === AGENT && rejected++ < 2,
    });
    await until(() => agent.loop.records.length >= 3);
    const first = agent.loop.records.find((r) => r.invalid > 0);
    expect(first?.by).toBe("model");
    expect(stub.submissions.filter((s) => s.status === "rejected").length).toBe(2);
    atMostOnce(stub);
  });

  it("the server resolves a decision by timeout while the model thinks: the agent drops it and goes on", async () => {
    let stub!: StubServer;
    let timedOut = -1;
    const env = await setup((loop) => {
      const good = scriptedResponder(loop, 5);
      return async (turn) => {
        const id = decisionIdOf(turn.prompt) ?? -1;
        if (timedOut === -1 && id > 0) {
          timedOut = id;
          stub.timeout(id);
        }
        return good(turn);
      };
    });
    stub = env.stub;
    await until(() => env.agent.loop.records.length >= 4);
    const record = env.agent.loop.records.find((r) => r.decisionId === timedOut);
    expect(record?.by).toBe("elsewhere");
    expect(stub.resolutions.get(timedOut)?.by).toBe("timeout");
    // The tool re-read the state and did not POST for the timed-out decision.
    expect(stub.submissions.filter((s) => s.decisionId === timedOut)).toEqual([]);
    atMostOnce(stub);
  });

  it("the server goes down and comes back: the agent retries and carries on", async () => {
    const { stub, agent } = await setup((loop) => scriptedResponder(loop, 6));
    await until(() => agent.loop.records.length >= 2);
    await stub.stop();
    await sleep(1_500);
    const before = agent.loop.records.length;
    await stub.start();
    await until(() => agent.loop.records.length >= before + 3);
    atMostOnce(stub);
  });
});
