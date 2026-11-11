import { describe, expect, it } from "vitest";
import {
  ACTIONS_PER_TURN,
  BANK_STARTING_CASH_LOTS,
  BANK_STARTING_CONTAINER_LOTS,
  COLORS,
  type Color,
  END_GAME_LOAN_COST,
  FACTORY_BUILD_COSTS,
  FACTORY_LOT_PRICES,
  HARBOR_LOT_PRICES,
  LEFTOVER_VALUE,
  LOAN_AMOUNT,
  LOAN_INTEREST,
  MAX_FACTORIES,
  MAX_LOANS,
  MAX_WAREHOUSES,
  ONCE_PER_TURN_ACTIONS,
  SCORING_CARDS,
  SCORING_VALUES,
  SEIZURE_ORDER,
  SETUP_TABLE,
  SHIP_CAPACITY,
  STARTING_CASH,
  STARTING_FACTORY_LOT,
  STORAGE_PER_FACTORY,
  STORAGE_PER_WAREHOUSE,
  WAREHOUSE_BUILD_COSTS,
} from "../src/index.js";

const ROWS = ["ten", "twoValue", "six", "four", "two"] as const;
/** The colour cycle all five cards are rotations of (RULINGS "Rules data"). */
const CYCLE: Color[] = ["white", "green", "red", "blue", "yellow"];

describe("scoring cards", () => {
  it("are the five cards of RULINGS Rules data", () => {
    const rows = SCORING_CARDS.map((card) => [card.id, ...ROWS.map((row) => card[row])]);
    expect(rows).toEqual([
      [1, "white", "green", "red", "blue", "yellow"],
      [2, "green", "red", "blue", "yellow", "white"],
      [3, "blue", "yellow", "white", "green", "red"],
      [4, "red", "blue", "yellow", "white", "green"],
      [5, "yellow", "white", "green", "red", "blue"],
    ]);
  });

  it("are each a rotation of white, green, red, blue, yellow", () => {
    for (const card of SCORING_CARDS) {
      const start = CYCLE.indexOf(card.ten);
      const rotation = CYCLE.map((_, i) => CYCLE[(start + i) % CYCLE.length]);
      expect(ROWS.map((row) => card[row])).toEqual(rotation);
    }
  });

  it("give each colour each value on exactly one card", () => {
    for (const row of ROWS) {
      expect(SCORING_CARDS.map((card) => card[row]).sort()).toEqual([...COLORS].sort());
    }
  });

  it("score $10, two-value $10/$5, $6, $4, $2 by row (pg. 18)", () => {
    expect(SCORING_VALUES).toEqual({
      ten: 10,
      twoValueFull: 10,
      twoValueReduced: 5,
      six: 6,
      four: 4,
      two: 2,
    });
  });
});

describe("rules tables", () => {
  it("has the pg. 2 setup table", () => {
    expect(SETUP_TABLE).toEqual({
      3: {
        auctionTokens: 1,
        warehouses: 12,
        factoriesPerColor: 2,
        containersPerColor: { short: 9, standard: 11, extended: 12 },
      },
      4: {
        auctionTokens: 1,
        warehouses: 16,
        factoriesPerColor: 3,
        containersPerColor: { short: 11, standard: 14, extended: 16 },
      },
      5: {
        auctionTokens: 2,
        warehouses: 20,
        factoriesPerColor: 4,
        containersPerColor: { short: 13, standard: 17, extended: 20 },
      },
    });
  });

  it("has the colours, lots, build tracks and storage", () => {
    expect([...COLORS]).toEqual(["red", "yellow", "green", "blue", "white"]);
    expect([...FACTORY_LOT_PRICES]).toEqual([1, 2, 3, 4]);
    expect([...HARBOR_LOT_PRICES]).toEqual([2, 3, 4, 5, 6]);
    expect(FACTORY_LOT_PRICES[STARTING_FACTORY_LOT]).toBe(2);
    expect([...FACTORY_BUILD_COSTS]).toEqual([0, 6, 9, 12]);
    expect([...WAREHOUSE_BUILD_COSTS]).toEqual([0, 4, 5, 6, 7]);
    expect([MAX_FACTORIES, MAX_WAREHOUSES]).toEqual([4, 5]);
    // Factory track storage reads 2, 4, 6, 8; warehouse track 1..5 (pg. 4).
    expect([1, 2, 3, 4].map((n) => n * STORAGE_PER_FACTORY)).toEqual([2, 4, 6, 8]);
    expect([1, 2, 3, 4, 5].map((n) => n * STORAGE_PER_WAREHOUSE)).toEqual([1, 2, 3, 4, 5]);
    expect(SHIP_CAPACITY).toBe(5);
  });

  it("has the cash, loan, Bank and scoring constants", () => {
    expect(STARTING_CASH).toBe(20);
    expect([LOAN_AMOUNT, MAX_LOANS, LOAN_INTEREST, END_GAME_LOAN_COST]).toEqual([10, 2, 1, 11]);
    expect([...BANK_STARTING_CASH_LOTS]).toEqual([1, 2, 3]);
    expect([...BANK_STARTING_CONTAINER_LOTS]).toEqual([2, 1, 0]);
    expect(LEFTOVER_VALUE).toEqual({ ship: 3, holdingArea: 3, harbor: 2, factory: 0 });
    expect(ACTIONS_PER_TURN).toBe(2);
    expect([...ONCE_PER_TURN_ACTIONS]).toEqual(["produce", "callBank"]);
  });
});

describe("rules data is frozen", () => {
  const tables = {
    COLORS,
    FACTORY_LOT_PRICES,
    HARBOR_LOT_PRICES,
    FACTORY_BUILD_COSTS,
    WAREHOUSE_BUILD_COSTS,
    BANK_STARTING_CASH_LOTS,
    BANK_STARTING_CONTAINER_LOTS,
    LEFTOVER_VALUE,
    SCORING_VALUES,
    SCORING_CARDS,
    SETUP_TABLE,
    ONCE_PER_TURN_ACTIONS,
    SEIZURE_ORDER,
  };

  function expectDeepFrozen(value: unknown, path: string): void {
    if (typeof value !== "object" || value === null) return;
    expect(Object.isFrozen(value), path).toBe(true);
    for (const [key, item] of Object.entries(value)) expectDeepFrozen(item, `${path}.${key}`);
  }

  it.each(Object.entries(tables))("%s", (name, table) => {
    expectDeepFrozen(table, name);
  });

  it("throws on an attempt to change a table", () => {
    expect(() => {
      (SETUP_TABLE[3].containersPerColor as { short: number }).short = 99;
    }).toThrow(TypeError);
    expect(() => {
      (SCORING_CARDS[0] as { ten: string }).ten = "red";
    }).toThrow(TypeError);
    expect(SETUP_TABLE[3].containersPerColor.short).toBe(9);
  });
});

describe("seizure order", () => {
  it("is scoring area, ship, holding area, harbor, factory (pg. 17)", () => {
    expect([...SEIZURE_ORDER]).toEqual(["scoringArea", "ship", "holdingArea", "harbor", "factory"]);
  });
});
