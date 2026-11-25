import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createGameFile,
  GAME_FILE,
  gameReasoning,
  loadGame,
  parseOptions,
  writeNewGame,
} from "../src/config.js";
import { agentEnv, BASE_KEYS, NETWORK_KEYS, serverEnv } from "../src/env.js";

const parent: NodeJS.ProcessEnv = {
  PATH: "/usr/bin",
  HOME: "/home/me",
  TMPDIR: "/tmp",
  LANG: "C.UTF-8",
  HTTPS_PROXY: "http://proxy:1",
  https_proxy: "http://proxy:1",
  NO_PROXY: "localhost,.internal",
  NODE_EXTRA_CA_CERTS: "/ca.pem",
  SSL_CERT_FILE: "/ca.pem",
  NODE_OPTIONS: "--use-openssl-ca",
  OPENROUTER_API_KEY: "sk-or-secret-key",
  AWS_SECRET_ACCESS_KEY: "aws",
  GITHUB_TOKEN: "gh",
  CONTAINER_PLAYER_TOKEN: "leaked-from-parent",
  CONTAINER_AGENT_MODEL: "something/else",
  CONTAINER_AGENT_BASE_URL: "http://evil",
  CONTAINER_AGENT_TEST_DIE_AT: "long-poll:1",
  CONTAINER_AGENT_REASONING: "high",
  EMPTY: "",
};

const seat = {
  serverUrl: "http://127.0.0.1:4173",
  token: "a".repeat(64),
  dbPath: "/data/agent-1.db",
  name: "Captain Crane",
  live: true,
  marginMs: null,
  reasoning: "off" as const,
};

describe("server env", () => {
  it("has only the basics: no API key, no proxy, nothing else", () => {
    const env = serverEnv(parent);
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TMPDIR"]);
    expect(Object.values(env)).not.toContain("sk-or-secret-key");
  });
});

describe("agent env", () => {
  it("is exactly the allowlist: its own seat, the key, the network settings", () => {
    const env = agentEnv(parent, seat);
    expect(Object.keys(env).sort()).toEqual(
      [
        "CONTAINER_AGENT_DB",
        "CONTAINER_AGENT_NAME",
        "CONTAINER_PLAYER_TOKEN",
        "CONTAINER_SERVER_URL",
        "HOME",
        "HTTPS_PROXY",
        "LANG",
        "NODE_EXTRA_CA_CERTS",
        "NODE_OPTIONS",
        "NO_PROXY",
        "OPENROUTER_API_KEY",
        "PATH",
        "SSL_CERT_FILE",
        "TMPDIR",
        "https_proxy",
        "no_proxy",
      ].sort(),
    );
    expect(env.CONTAINER_PLAYER_TOKEN).toBe(seat.token);
    expect(env.CONTAINER_AGENT_DB).toBe(seat.dbPath);
    expect(env.CONTAINER_SERVER_URL).toBe(seat.serverUrl);
    expect(env.OPENROUTER_API_KEY).toBe("sk-or-secret-key");
    for (const key of Object.keys(env)) {
      expect([
        ...BASE_KEYS,
        ...NETWORK_KEYS,
        "CONTAINER_SERVER_URL",
        "CONTAINER_PLAYER_TOKEN",
        "CONTAINER_AGENT_DB",
        "CONTAINER_AGENT_NAME",
        "CONTAINER_AGENT_MARGIN_MS",
        "CONTAINER_AGENT_REASONING",
        "OPENROUTER_API_KEY",
      ]).toContain(key);
    }
  });

  it("always sends the game server's hosts around any proxy", () => {
    const env = agentEnv(parent, seat);
    expect(env.NO_PROXY).toBe("localhost,.internal,127.0.0.1");
    expect(env.no_proxy).toBe("localhost,.internal,127.0.0.1");
    const bare = agentEnv({ PATH: "/bin", HTTPS_PROXY: "http://p:1" }, { ...seat, live: false });
    expect(bare.NO_PROXY).toBe("127.0.0.1,localhost");
    expect(bare.no_proxy).toBe("127.0.0.1,localhost");
    const both = agentEnv(
      { no_proxy: " 127.0.0.1 , example.com", NO_PROXY: "other" },
      { ...seat, live: false },
    );
    expect(both.no_proxy).toBe("127.0.0.1,example.com,localhost");
    expect(both.NO_PROXY).toBe("other,127.0.0.1,localhost");
  });

  it("scripted agents get no API key; the margin is passed when set", () => {
    const env = agentEnv(parent, { ...seat, live: false, marginMs: 300 });
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(Object.values(env)).not.toContain("sk-or-secret-key");
    expect(env.CONTAINER_AGENT_MARGIN_MS).toBe("300");
  });

  it("passes a reasoning level other than off (the agent's default), never the parent's own", () => {
    // The parent's CONTAINER_AGENT_REASONING is not passed through: only the game's level is.
    expect(agentEnv(parent, seat).CONTAINER_AGENT_REASONING).toBeUndefined();
    for (const reasoning of ["low", "medium", "high"] as const) {
      expect(agentEnv(parent, { ...seat, reasoning }).CONTAINER_AGENT_REASONING).toBe(reasoning);
      expect(agentEnv(parent, { ...seat, live: false, reasoning }).CONTAINER_AGENT_REASONING).toBe(
        reasoning,
      );
    }
  });

  it("never carries another seat's token or the game's files", () => {
    const tokens = ["1".repeat(64), "2".repeat(64), "3".repeat(64)];
    const envs = tokens.map((token, i) =>
      agentEnv(parent, { ...seat, token, dbPath: `/data/agent-${i}.db` }),
    );
    envs.forEach((env, i) => {
      const values = Object.values(env).join("\n");
      tokens.forEach((t, j) => {
        if (j !== i) expect(values).not.toContain(t);
      });
      expect(values).not.toMatch(/game\.json|game\.db/);
    });
  });

  it("refuses a live agent without a key", () => {
    expect(() => agentEnv({ PATH: "/bin" }, seat)).toThrow(/OPENROUTER_API_KEY/);
  });
});

describe("the reasoning level from game.json to the agents", () => {
  it("round-trips: the new game's level reaches every agent, and again after --resume", () => {
    const root = mkdtempSync(join(tmpdir(), "launcher-env-"));
    try {
      const game = createGameFile(parseOptions(["--agent-reasoning", "medium"]));
      const dir = writeNewGame(join(root, "g"), game);
      writeFileSync(join(dir, "game.db"), "");
      const envsOf = (g: typeof game) =>
        g.seats.slice(1).map((s) =>
          agentEnv(parent, {
            ...seat,
            token: s.token,
            name: s.name,
            reasoning: gameReasoning(g),
          }),
        );
      for (const env of envsOf(game)) expect(env.CONTAINER_AGENT_REASONING).toBe("medium");
      const resumed = loadGame(dir).game;
      expect(resumed).toEqual(game);
      for (const env of envsOf(resumed)) expect(env.CONTAINER_AGENT_REASONING).toBe("medium");

      // A game file from before the setting existed resumes with reasoning off: nothing passed.
      const { agents: _, ...old } = game;
      const oldDir = join(root, "old");
      writeNewGame(oldDir, old);
      writeFileSync(join(oldDir, "game.db"), "");
      const oldGame = loadGame(oldDir).game;
      expect(oldGame.agents).toBeUndefined();
      for (const env of envsOf(oldGame)) expect(env.CONTAINER_AGENT_REASONING).toBeUndefined();
      expect(GAME_FILE).toBe("game.json");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
