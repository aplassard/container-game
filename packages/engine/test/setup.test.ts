import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  COLORS,
  checkInvariants,
  createGame,
  emptyCounts,
  type GameConfig,
  type GameState,
  SCORING_CARDS,
  SETUP_TABLE,
  sumCounts,
  sumLots,
} from "../src/index.js";
import { ALL_SHAPES, configArb } from "./arbitraries.js";

const SEEDS = Array.from({ length: 25 }, (_, i) => i * 7919 - 50);

describe.each(ALL_SHAPES)("setup: $players players, $length", ({ players, length }) => {
  const table = SETUP_TABLE[players];
  const perColor = table.containersPerColor[length];

  it.each(SEEDS)("seed %i", (seed) => {
    const state = createGame({ players, length, seed });
    const factoryColors = state.players.map((p) => p.factories[0]);
    const bankColors = COLORS.filter((c) => sumLots(state.bank.containerLots, c) > 0);

    // Supply: the counted-out supply minus what setup took (pg. 2-3).
    for (const color of COLORS) {
      const dealt = factoryColors.filter((c) => c === color).length;
      const inBank = bankColors.includes(color) ? 1 : 0;
      expect(state.supply.containers[color]).toBe(perColor - inBank - dealt);
      expect(state.supply.factories[color]).toBe(table.factoriesPerColor - dealt);
    }
    expect(sumCounts(state.supply.containers)).toBe(5 * perColor - 3 - players);
    expect(state.supply.warehouses).toBe(table.warehouses - players);
    expect(state.supply.cash).toBe(-(20 * players + 6));

    // Bank: 2 / 1 / 0 containers of 3 different colours; $1 / $2 / $3.
    expect(state.bank.containerLots.map(sumCounts)).toEqual([2, 1, 0]);
    expect(bankColors).toHaveLength(3);
    expect(state.bank.cashLots).toEqual([1, 2, 3]);
    expect(state.bank.auctionTokens).toBe(table.auctionTokens);
    expect(state.bank.auctions).toEqual([]);

    // Players.
    expect(state.players).toHaveLength(players);
    expect(new Set(factoryColors).size).toBe(players);
    const cards = state.players.map((p) => p.scoringCard);
    expect(new Set(cards).size).toBe(players);
    for (const p of state.players) {
      const color = p.factories[0];
      if (!color) throw new Error("no starting factory");
      const startingLots = [
        emptyCounts(),
        { ...emptyCounts(), [color]: 1 },
        emptyCounts(),
        emptyCounts(),
      ];
      expect(SCORING_CARDS.map((c) => c.id)).toContain(p.scoringCard);
      expect(p).toEqual({
        id: state.players.indexOf(p),
        cash: 20,
        scoringCard: p.scoringCard,
        factories: [color],
        warehouses: 1,
        factoryLots: startingLots,
        harborLots: [emptyCounts(), emptyCounts(), emptyCounts(), emptyCounts(), emptyCounts()],
        reserveTokens: { factory: [0, 0, 0, 0], harbor: [0, 0, 0, 0, 0] },
        ship: { location: "ocean", cargo: emptyCounts() },
        holdingArea: emptyCounts(),
        scoringArea: emptyCounts(),
        loans: 0,
      });
    }

    // Turn and decisions: the first player's turn decision is the one open decision.
    expect(state.firstPlayer).toBeGreaterThanOrEqual(0);
    expect(state.firstPlayer).toBeLessThan(players);
    expect(state.turn).toEqual({
      activePlayer: state.firstPlayer,
      step: "actions",
      actionsUsed: 0,
      produced: false,
      calledBank: false,
      wonBankAuction: false,
      gameEndTriggered: false,
    });
    expect(state.openDecisions).toEqual([{ id: 0, kind: "turn", player: state.firstPlayer }]);
    expect(state.nextDecisionId).toBe(1);
    expect(state.delivery).toBeNull();
    expect(state.phase).toBe("playing");
    expect(state.config).toEqual({ players, length, seed });
  });
});

describe("setup randomness", () => {
  const states = Array.from({ length: 200 }, (_, seed) =>
    createGame({ players: 5, length: "standard", seed }),
  );

  it("varies the first player, factories, cards and Bank containers with the seed", () => {
    expect(new Set(states.map((s) => s.firstPlayer)).size).toBe(5);
    for (const seat of [0, 1, 2, 3, 4]) {
      expect(new Set(states.map((s) => s.players[seat]?.factories[0])).size).toBe(5);
      expect(new Set(states.map((s) => s.players[seat]?.scoringCard)).size).toBe(5);
    }
    for (const color of COLORS) {
      expect(states.some((s) => s.bank.containerLots[0][color] > 0)).toBe(true);
      expect(states.some((s) => s.bank.containerLots[1][color] > 0)).toBe(true);
    }
  });
});

describe("createGame", () => {
  it("is deterministic: the same config gives a deep-equal state", () => {
    fc.assert(
      fc.property(configArb, (config) => {
        expect(createGame(config)).toEqual(createGame({ ...config }));
      }),
    );
  });

  it("gives a valid, JSON-round-trippable state for every config and seed", () => {
    fc.assert(
      fc.property(configArb, (config) => {
        const state = createGame(config);
        checkInvariants(state);
        const copy: GameState = JSON.parse(JSON.stringify(state));
        expect(copy).toStrictEqual(state);
      }),
    );
  });

  it("gives different setups for different seeds", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 }), (seed) => {
        const setups = new Set(
          [seed, seed + 1, seed + 2, seed + 3].map((s) =>
            JSON.stringify(createGame({ players: 4, length: "short", seed: s }).players),
          ),
        );
        expect(setups.size).toBeGreaterThan(1);
      }),
    );
  });

  it("does not keep a reference to the config", () => {
    const config: GameConfig = { players: 3, length: "short", seed: 1 };
    const state = createGame(config);
    config.seed = 2;
    expect(state.config.seed).toBe(1);
  });

  it.each([
    [{ players: 2, length: "short", seed: 1 }, /players/],
    [{ players: 6, length: "short", seed: 1 }, /players/],
    [{ players: 3, length: "long", seed: 1 }, /length/],
    [{ players: 3, length: "short", seed: 0.5 }, /seed/],
    [{ players: 3, length: "short", seed: 2 ** 60 }, /seed/],
  ])("rejects the invalid config %j", (config, message) => {
    expect(() => createGame(config as GameConfig)).toThrow(message);
  });
});

describe("setup draw order", () => {
  // Pinned so that any change to the order or number of PRNG draws fails: replays depend on it.
  it.each([
    [3, 1, ["red", "blue", "yellow"], [4, 3, 2]],
    [4, 3, ["red", "blue", "yellow", "white"], [4, 3, 2, 5]],
    [5, 0, ["red", "blue", "yellow", "white", "green"], [4, 3, 2, 5, 1]],
  ] as const)("seed 2026, %i players", (players, firstPlayer, factories, cards) => {
    const state = createGame({ players, length: "standard", seed: 2026 });
    expect(state.firstPlayer).toBe(firstPlayer);
    expect(state.players.map((p) => p.factories[0])).toEqual(factories);
    expect(state.players.map((p) => p.scoringCard)).toEqual(cards);
    expect(state.bank.containerLots[0]).toEqual({ ...emptyCounts(), yellow: 1, blue: 1 });
    expect(state.bank.containerLots[1]).toEqual({ ...emptyCounts(), white: 1 });
    expect(state.prng).toBe(2335521115);
  });
});
