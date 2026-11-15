// Kill/restart with real child processes: the built agent (faux model) plays seat 1 against the
// engine-backed stub; a test hook SIGKILLs it at a chosen point; it is restarted on the same Pi
// Durable SQLite file. The stub must have recorded at most one accepted submission per decision
// (any duplicate answered already_resolved), never a submission for a decision the agent does not
// own, and the agent must keep resolving decisions after the restart (no stuck agent).

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { sleep } from "../src/api.js";
import { StubServer } from "../src/testing/stub-server.js";
import { autoplayer, tempDir } from "./helpers.js";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const MAIN = join(PACKAGE, "dist", "main.js");
const AGENT = 1;
const FAKE_KEY = "fake-openrouter-key-0000-SECRET-0000";

beforeAll(() => {
  // CI builds before testing; a bare `vitest` run builds here once.
  if (!existsSync(MAIN) || !existsSync(join(PACKAGE, "..", "engine", "dist", "index.js"))) {
    execFileSync("npm", ["run", "build"], { cwd: PACKAGE, stdio: "ignore" });
  }
}, 120_000);

interface Child {
  proc: ChildProcess;
  logs: string[];
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function spawnAgent(stub: StubServer, db: string, extra: Record<string, string> = {}): Child {
  const proc = spawn(process.execPath, ["--no-warnings", MAIN, "--faux"], {
    env: {
      PATH: process.env.PATH ?? "",
      CONTAINER_SERVER_URL: stub.url,
      CONTAINER_PLAYER_TOKEN: stub.tokens[AGENT] ?? "",
      CONTAINER_AGENT_DB: db,
      CONTAINER_AGENT_NAME: "seat1",
      CONTAINER_AGENT_POLL_WAIT_MS: "1000",
      CONTAINER_AGENT_MARGIN_MS: "1000",
      CONTAINER_AGENT_LOG_LEVEL: "debug",
      OPENROUTER_API_KEY: FAKE_KEY,
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  proc.stderr?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));
  proc.stdout?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
    proc.on("exit", (code, signal) => done({ code, signal })),
  );
  return { proc, logs, exit };
}

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

function acceptedBy(stub: StubServer, seat: number): number {
  return stub.submissions.filter((s) => s.seat === seat && s.status === "accepted").length;
}

function resolvedFor(stub: StubServer, seat: number): number {
  return [...stub.resolutions.values()].filter((r) => r.owner === seat).length;
}

async function newStub(seed: number, deadlineMs = 6_000): Promise<StubServer> {
  const stub = new StubServer({
    config: { players: 3, length: "short", seed },
    agentSeats: [AGENT],
    deadlineMs,
    autoplay: autoplayer(seed + 100),
  });
  await stub.start();
  cleanup.push(() => stub.stop());
  return stub;
}

function checkInvariants(stub: StubServer, logs: string[]): void {
  const accepted = stub.submissions.filter((s) => s.status === "accepted").map((s) => s.decisionId);
  expect(new Set(accepted).size, "at most one accepted submission per decision").toBe(
    accepted.length,
  );
  expect(
    stub.submissions.filter((s) => s.status === "not_owner"),
    "never a decision it does not own",
  ).toEqual([]);
  const text = logs.join("");
  expect(text).not.toContain(FAKE_KEY);
  expect(text).not.toContain(stub.tokens[AGENT]);
}

const POINTS = [
  ["before-model", 2],
  ["in-model", 2],
  ["tool-before-post", 2],
  ["tool-after-post", 2],
  ["after-run", 2],
  ["between-decisions", 2],
  ["long-poll", 2],
] as const;

describe("kill and restart (child processes)", () => {
  for (const [point, n] of POINTS) {
    it(`SIGKILL at ${point}: no duplicate action, the agent carries on after a restart`, async () => {
      const stub = await newStub(21);
      const db = join(tempDir(), "agent.sqlite");
      const first = spawnAgent(stub, db, { CONTAINER_AGENT_TEST_DIE_AT: `${point}:${n}` });
      const died = await first.exit;
      expect(died.signal).toBe("SIGKILL");
      expect(first.logs.join("")).toContain("test hook: dying");
      const openAtKill = stub.state.openDecisions
        .filter((d) => d.player === AGENT)
        .map((d) => d.id);
      const resolvedBefore = resolvedFor(stub, AGENT);

      const second = spawnAgent(stub, db);
      cleanup.push(async () => {
        second.proc.kill("SIGKILL");
        await second.exit;
      });
      await until(
        () => resolvedFor(stub, AGENT) >= resolvedBefore + 4,
        25_000,
        "decisions after the restart",
      );
      // The decisions open at the kill were resolved, by the agent where its deadline allowed.
      for (const id of openAtKill) expect(stub.resolutions.has(id)).toBe(true);
      second.proc.kill("SIGTERM");
      const stopped = await second.exit;
      expect(stopped.code).toBe(0);
      checkInvariants(stub, [...first.logs, ...second.logs]);
      if (point === "tool-after-post") {
        // The accepted POST was replayed after the restart and answered already_resolved, or the
        // rerun found the decision gone and did not POST at all.
        const dup = stub.submissions.filter((s) => s.status === "already_resolved");
        for (const s of dup) expect(stub.acceptedFor(s.decisionId).length).toBe(1);
      }
      expect(acceptedBy(stub, AGENT)).toBeGreaterThan(0);
    }, 40_000);
  }

  it("a run cut off in the model call, whose decision timed out meanwhile, is swept before it resumes: no paid call for it", async () => {
    const stub = await newStub(27);
    const db = join(tempDir(), "agent.sqlite");
    const first = spawnAgent(stub, db, { CONTAINER_AGENT_TEST_DIE_AT: "in-model:2" });
    expect((await first.exit).signal).toBe("SIGKILL");
    const cut = stub.state.openDecisions.filter((d) => d.player === AGENT).map((d) => d.id);
    expect(cut.length).toBeGreaterThan(0);
    for (const id of cut) stub.timeout(id);
    const second = spawnAgent(stub, db);
    cleanup.push(async () => {
      second.proc.kill("SIGKILL");
      await second.exit;
    });
    const before = resolvedFor(stub, AGENT);
    await until(
      () => resolvedFor(stub, AGENT) >= before + 3,
      25_000,
      "decisions after the restart",
    );
    second.proc.kill("SIGTERM");
    expect((await second.exit).code).toBe(0);
    const asked = second.logs
      .join("")
      .split("\n")
      .filter((l) => l.includes("faux model asked"))
      .map((l) => (JSON.parse(l) as { decision: number }).decision);
    for (const id of cut) expect(asked).not.toContain(id);
    expect(asked.length).toBeGreaterThan(0);
    checkInvariants(stub, [...first.logs, ...second.logs]);
  }, 40_000);

  it("the stub server restarts mid-game: the agent process keeps playing", async () => {
    const stub = await newStub(23);
    const db = join(tempDir(), "agent.sqlite");
    const child = spawnAgent(stub, db);
    cleanup.push(async () => {
      child.proc.kill("SIGKILL");
      await child.exit;
    });
    await until(() => acceptedBy(stub, AGENT) >= 2, 20_000, "first decisions");
    await stub.stop();
    await sleep(1_200);
    await stub.start();
    const before = resolvedFor(stub, AGENT);
    await until(
      () => resolvedFor(stub, AGENT) >= before + 3,
      25_000,
      "decisions after the server restart",
    );
    child.proc.kill("SIGTERM");
    expect((await child.exit).code).toBe(0);
    checkInvariants(stub, child.logs);
  }, 40_000);

  it("a game that finishes makes the agent exit 0", async () => {
    const stub = await newStub(25);
    const db = join(tempDir(), "agent.sqlite");
    const child = spawnAgent(stub, db, { CONTAINER_AGENT_FAUX_SEED: "3" });
    cleanup.push(async () => {
      child.proc.kill("SIGKILL");
      await child.exit;
    });
    const exit = await child.exit;
    expect(stub.state.phase).toBe("finished");
    expect(exit.code).toBe(0);
    checkInvariants(stub, child.logs);
  }, 40_000);
});
