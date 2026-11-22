import { describe, expect, it } from "vitest";
import { checkMove } from "../src/decisions.js";
import {
  defaultChoice,
  type GameState,
  IllegalMoveError,
  INTERNAL_ERROR,
  resolve,
  validate,
} from "../src/index.js";
import {
  expectRejected,
  factory,
  fixture,
  giveHarborLots,
  harbor,
  openId,
  play,
  player,
  structuredCloneJson,
} from "./fixtures.js";

/** Reasons quote untrusted input only in short, capped fragments. */
const REASON_BOUND = 300;

function deepArray(depth: number): unknown {
  return JSON.parse("[".repeat(depth) + "]".repeat(depth));
}

function revokedProxy(): object {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
}

/** Rejected by validate (bounded reason), checkMove, resolve (IllegalMoveError only) and defaultChoice. */
function expectBadId(id: unknown): void {
  const state = fixture();
  const before = JSON.stringify(state);
  const verdict = validate(state, id, { kind: "endTurn" });
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) {
    expect(verdict.reason).toContain("decision id must be a non-negative whole number");
    expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
  }
  expect(checkMove(state, id, { kind: "endTurn" }).ok).toBe(false);
  for (const call of [
    () => resolve(state, id, { kind: "endTurn" }, "player"),
    () => defaultChoice(state, id),
  ]) {
    let thrown: unknown;
    try {
      call();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(IllegalMoveError);
    if (thrown instanceof IllegalMoveError) {
      expect(thrown.decisionId).toBeNull();
      expect(thrown.message.length).toBeLessThan(REASON_BOUND);
    }
  }
  expect(JSON.stringify(state)).toBe(before);
}

describe("hostile decision ids", () => {
  const cases: [string, () => unknown][] = [
    ["a 200,000-deep nested array", () => deepArray(200_000)],
    ["a 5 MB string", () => "x".repeat(5_000_000)],
    ["a BigInt", () => 10n],
    ["an object", () => ({ id: 0 })],
    ["NaN", () => Number.NaN],
    ["-1", () => -1],
    ["1.5", () => 1.5],
    ["a numeric string", () => "0"],
    ["a symbol", () => Symbol("id")],
    ["a revoked Proxy", revokedProxy],
    ["a function", () => () => 0],
  ];
  for (const [name, make] of cases) {
    it(`rejects ${name}`, () => {
      expectBadId(make());
    });
  }

  it("names an unknown well-formed id once", () => {
    let message = "";
    try {
      defaultChoice(fixture(), 99);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toBe("decision 99 is not open");
  });
});

describe("hostile choices", () => {
  const throwingProxy = new Proxy(
    {},
    {
      get() {
        throw new Error("boom");
      },
      ownKeys() {
        throw new Error("boom");
      },
    },
  );
  const throwingGetter = {
    get kind(): string {
      throw new Error("getter");
    },
  };
  const nestedGetter = {
    kind: "reprice",
    district: "factory",
    lots: [
      {
        get red(): number {
          throw new Error("getter");
        },
      },
      {},
      {},
      {},
    ],
  };
  const cases: [string, unknown, string][] = [
    ["a Proxy whose traps throw", throwingProxy, "malformed choice"],
    ["a revoked Proxy", revokedProxy(), "malformed choice"],
    ["a throwing getter", throwingGetter, "malformed choice"],
    ["a throwing getter deep inside", nestedGetter, "malformed choice"],
    ["a 200,000-deep nested choice", deepArray(200_000), "nested too deeply"],
    [
      "a deep value in a field",
      { kind: "reprice", district: deepArray(200_000), lots: [] },
      "nested too deeply",
    ],
    ["a class instance", new Date(0), "must be a plain object"],
    ["a BigInt field", { kind: "endTurn", x: 1n }, "not a JSON value"],
    [
      "a huge array",
      { kind: "produce", colors: new Array(1_000_000).fill("red"), factoryLots: [] },
      "too large",
    ],
  ];
  for (const [name, choice, reason] of cases) {
    it(`rejects ${name} without throwing`, () => {
      expect(() => checkMove(fixture(), 0, choice)).not.toThrow();
      expectRejected(fixture(), choice, reason);
    });
  }

  it("reads each property once, so a choice cannot change between check and apply", () => {
    let reads = 0;
    const choice = {
      get kind(): string {
        reads += 1;
        if (reads > 1) throw new Error("read twice");
        return "endTurn";
      },
    };
    const { state } = resolve(fixture(), 0, choice, "player");
    expect(state.turn.activePlayer).toBe(1);
    expect(reads).toBe(1);
  });
});

describe("reasons stay short", () => {
  const huge = "y".repeat(1_000_000);
  const cases: [string, unknown][] = [
    ["a 1 MB key", JSON.parse(`{"kind":"endTurn","${huge}":1}`)],
    ["a 1 MB kind", { kind: huge }],
    ["a 1 MB colour", { kind: "build", building: "factory", color: huge }],
    ["a 1 MB building", { kind: "build", building: huge }],
    ["a 1 MB destination", { kind: "sail", to: huge }],
    [
      "a 1 MB colour key in a lot",
      { kind: "reprice", district: "factory", lots: [{ [huge]: 1 }, {}, {}, {}] },
    ],
  ];
  for (const [name, choice] of cases) {
    it(`for ${name}`, () => {
      const verdict = validate(fixture(), 0, choice);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason.length).toBeLessThan(REASON_BOUND);
    });
  }
});

describe("normalization", () => {
  it("stores -0 as 0, so the state equals its JSON round trip", () => {
    const state = fixture();
    const lots = factory({ 3: { red: 1 } });
    (lots[0] as { red: number }).red = -0;
    const next = play(state, { kind: "reprice", district: "factory", lots }).state;
    const lot = player(next, 0).factoryLots[0];
    expect(Object.is(lot.red, 0)).toBe(true);
    expect(JSON.parse(JSON.stringify(next))).toEqual(next);
  });

  it("rejects arrays with holes", () => {
    // biome-ignore lint/suspicious/noSparseArray: the hole is the point of the test
    const colors = [, "red"];
    expectRejected(
      fixture(),
      { kind: "produce", colors, factoryLots: factory({ 1: { red: 2 } }) },
      "hole at index 0",
    );
    const lots = new Array(4);
    lots[1] = { red: 1 };
    expectRejected(fixture(), { kind: "reprice", district: "factory", lots }, "hole at index 0");
  });
});

describe("Sail to the Bank: load is optional", () => {
  it("loads nothing when load is omitted", () => {
    const { state, events } = play(fixture(), { kind: "sail", to: "bank" });
    expect(player(state, 0).ship.location).toBe("bank");
    expect(events.map((e) => e.type)).not.toContain("loaded");
  });

  it("still checks a load that is present", () => {
    expectRejected(
      fixture(),
      { kind: "sail", to: "bank", load: { red: 1 } },
      "holding area has nothing",
    );
  });
});

describe("the loans field", () => {
  it("is accepted as 0 on every choice that pays", () => {
    const state = fixture();
    const docked = fixture();
    giveHarborLots(docked, 1, harbor({ 0: { blue: 1 } }));
    player(docked, 0).ship.location = { harbor: 1 };
    const paying: [typeof state, unknown][] = [
      [state, { kind: "build", building: "warehouse", loans: 0 }],
      [
        state,
        { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }), loans: 0 },
      ],
      [
        state,
        {
          kind: "factoryPurchase",
          from: 1,
          bought: factory({ 1: { green: 1 } }),
          harborLots: harbor({ 0: { green: 1 } }),
          loans: 0,
        },
      ],
      [docked, { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }), loans: 0 }],
      [
        state,
        {
          kind: "sail",
          to: { harbor: 1 },
          purchase: { bought: harbor({ 0: { blue: 1 } }), loans: 0 },
        },
      ],
    ];
    giveHarborLots(state, 1, harbor({ 0: { blue: 1 } }));
    for (const [s, choice] of paying) expect(validate(s, openId(s), choice)).toEqual({ ok: true });
  });

  it("is an unexpected field on every choice that does not pay, whatever its value", () => {
    const state = fixture();
    for (const loans of [0, 1]) {
      for (const choice of [
        { kind: "endTurn", loans },
        { kind: "reprice", district: "factory", lots: factory({ 1: { red: 1 } }), loans },
        { kind: "sail", to: { harbor: 1 }, loans },
        { kind: "sail", to: "bank", loans },
      ]) {
        expectRejected(state, choice, 'unexpected field "loans"');
      }
    }
  });

  it("takes loans above 0 on every choice that pays (R-AUC-6), up to the loan limit", () => {
    const state = fixture();
    giveHarborLots(state, 1, harbor({ 0: { blue: 1 } }));
    const docked = structuredCloneJson(state);
    player(docked, 0).ship.location = { harbor: 1 };
    const paying: [GameState, Record<string, unknown>][] = [
      [state, { kind: "build", building: "warehouse" }],
      [state, { kind: "produce", colors: ["red"], factoryLots: factory({ 1: { red: 2 } }) }],
      [
        state,
        {
          kind: "factoryPurchase",
          from: 1,
          bought: factory({ 1: { green: 1 } }),
          harborLots: harbor({ 0: { green: 1 } }),
        },
      ],
      [docked, { kind: "harborPurchase", bought: harbor({ 0: { blue: 1 } }) }],
    ];
    for (const [s, choice] of paying) {
      for (const loans of [1, 2]) {
        expect(validate(s, openId(s), { ...choice, loans })).toEqual({ ok: true });
      }
      expectRejected(
        s,
        { ...choice, loans: 3 },
        "loans: you have 0 loan(s), so you may take at most 2 more",
      );
    }
    const anchor = {
      kind: "sail",
      to: { harbor: 1 },
      purchase: { bought: harbor({ 0: { blue: 1 } }), loans: 2 },
    };
    expect(validate(state, openId(state), anchor)).toEqual({ ok: true });
  });

  it("reports a malformed count on a paying choice", () => {
    expectRejected(fixture(), { kind: "build", building: "warehouse", loans: 0.5 }, "whole number");
  });
});

describe("validate stays total", () => {
  it("returns an internal error, not an exception, when the state is corrupt", () => {
    const state = fixture();
    // A corrupt state (no players) makes the strict check throw; validate must not, and must not
    // blame the player: this is an engine failure, not a malformed choice.
    const broken = { ...state, players: [] };
    const choice = { kind: "build", building: "warehouse" };
    expect(() => checkMove(broken, 0, choice)).toThrow();
    expect(validate(broken, 0, choice)).toEqual({ ok: false, reason: INTERNAL_ERROR });
    expect(INTERNAL_ERROR).toBe("internal error");
    // resolve rethrows the engine's own error, which is not an IllegalMoveError.
    let thrown: unknown;
    try {
      resolve(broken, 0, choice, "player");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(IllegalMoveError);
  });

  it('keeps "malformed choice" for input that throws while it is read', () => {
    const choice = Object.defineProperty({}, "kind", {
      enumerable: true,
      get(): never {
        throw new Error("getter");
      },
    });
    expect(validate(fixture(), 0, choice)).toEqual({ ok: false, reason: "malformed choice" });
  });
});
