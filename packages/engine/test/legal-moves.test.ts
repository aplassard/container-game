import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Color,
  emptyFactoryLots,
  emptyHarborLots,
  type GameState,
  legalMoves,
  type PlayerState,
  resolve,
  type TurnChoice,
  type TurnMoves,
  validate,
} from "../src/index.js";
import { configArb, seedArb } from "./arbitraries.js";
import { everyCandidateChoice, playRandomGame, Rng } from "./driver.js";
import { COLOR_LIST, fixture, openId, player, structuredCloneJson } from "./fixtures.js";

/** Choices that legalMoves says are unavailable: each must be rejected. */
function excludedChoices(state: GameState): TurnChoice[] {
  const id = openId(state);
  const moves = legalMoves(state, id);
  if (!moves) throw new Error("no turn decision");
  const me = player(state, moves.player);
  const out: TurnChoice[] = [];
  if (!moves.build.factory) {
    for (const color of COLOR_LIST) out.push({ kind: "build", building: "factory", color });
  }
  if (!moves.build.warehouse) out.push({ kind: "build", building: "warehouse" });
  if (!moves.produce) {
    // Every subset of owned colours, with the matching arrangement in the $1 lot.
    const owned = me.factories;
    for (let mask = 0; mask < 1 << owned.length; mask++) {
      const colors = owned.filter((_, i) => mask & (1 << i)) as Color[];
      const factoryLots = structuredCloneJson(me.factoryLots);
      for (const c of colors) factoryLots[0][c] += 1;
      out.push({ kind: "produce", colors, factoryLots });
    }
  }
  const single = <
    T extends ReturnType<typeof emptyFactoryLots> | ReturnType<typeof emptyHarborLots>,
  >(
    empty: T,
    lot: number,
    color: Color,
  ): T => {
    const target = empty[lot];
    if (target) target[color] = 1;
    return empty;
  };
  for (const seller of state.players) {
    if (seller.id === me.id) continue;
    seller.factoryLots.forEach((lot, i) => {
      for (const color of COLOR_LIST) {
        if (lot[color] === 0 || moves.factoryPurchase) continue;
        const bought = single(emptyFactoryLots(), i, color);
        const harborLots = structuredCloneJson(me.harborLots);
        harborLots[0][color] += 1;
        out.push({ kind: "factoryPurchase", from: seller.id, bought, harborLots });
      }
    });
    seller.harborLots.forEach((lot, i) => {
      for (const color of COLOR_LIST) {
        if (lot[color] === 0 || moves.harborPurchase) continue;
        out.push({ kind: "harborPurchase", bought: single(emptyHarborLots(), i, color) });
      }
    });
  }
  if (!moves.sail?.ocean) out.push({ kind: "sail", to: "ocean" });
  // Sail to a harbor: never your own; others only when offered (ship in the ocean, actions left).
  out.push({ kind: "sail", to: { harbor: me.id } });
  for (const p of state.players) {
    if (p.id !== me.id && !moves.sail?.harbors.some((h) => h.player === p.id)) {
      out.push({ kind: "sail", to: { harbor: p.id } });
    }
  }
  if (!moves.sail?.island) out.push({ kind: "sail", to: "island" });
  const bank = moves.sail?.bank;
  if (!bank) {
    out.push({ kind: "sail", to: "bank" });
  } else {
    // A load beyond the holding area, and a load beyond the free ship space.
    const beyondHolding = { ...me.holdingArea, red: me.holdingArea.red + 1 };
    out.push({ kind: "sail", to: "bank", load: beyondHolding });
    const total = COLOR_LIST.reduce((n, c) => n + me.holdingArea[c], 0);
    if (total > bank.maxLoad) {
      const load = { red: 0, yellow: 0, green: 0, blue: 0, white: 0 };
      let left = bank.maxLoad + 1;
      for (const c of COLOR_LIST) {
        const n = Math.min(left, me.holdingArea[c]);
        load[c] = n;
        left -= n;
      }
      out.push({ kind: "sail", to: "bank", load });
    }
  }
  return [
    ...out,
    ...withMaxLoans(out, moves.loans.available),
    ...loanExclusions(moves, me),
    ...callBankExclusions(moves, me),
  ];
}

const PAYING: readonly string[] = ["build", "produce", "factoryPurchase", "harborPurchase"];

/**
 * Every excluded payment again, with every loan still available: legalMoves offers a payment
 * whenever the loans make it affordable, so these must be rejected too.
 */
function withMaxLoans(excluded: readonly TurnChoice[], available: number): TurnChoice[] {
  if (available === 0) return [];
  return excluded
    .filter((c) => PAYING.includes(c.kind))
    .map((c) => ({ ...c, loans: available }) as TurnChoice);
}

/** Loan moves beyond what legalMoves offers: more loans than the limit, more repaid than allowed. */
function loanExclusions(moves: TurnMoves, me: PlayerState): TurnChoice[] {
  const beyond = moves.loans.available + 1;
  const out: TurnChoice[] = [
    { kind: "takeLoan", count: moves.takeLoan ? moves.takeLoan.max + 1 : 1 },
  ];
  out.push({ kind: "repayLoan", count: moves.repayLoan ? moves.repayLoan.max + 1 : 1 });
  // A payment that names more loans than are available, on a move that is otherwise offered.
  if (moves.build.warehouse) out.push({ kind: "build", building: "warehouse", loans: beyond });
  const [color] = moves.build.factory?.colors ?? [];
  if (color) out.push({ kind: "build", building: "factory", color, loans: beyond });
  const [set] = moves.produce?.sets ?? [];
  if (set) {
    const factoryLots = structuredCloneJson(me.factoryLots);
    for (const c of set) factoryLots[0][c] += 1;
    out.push({ kind: "produce", colors: set, factoryLots, loans: beyond });
  }
  return out;
}

/**
 * Call Bank choices legalMoves leaves out, each with every loan still available on a cash bid
 * (legalMoves offers a cash bid whenever the loans make it affordable): a bid on a lot that is not
 * offered, a bid below the minimum, more cash than the budget, more containers than held.
 */
function callBankExclusions(moves: TurnMoves, me: PlayerState): TurnChoice[] {
  const out: TurnChoice[] = [];
  const offered = moves.callBank?.lots ?? [];
  const loans = moves.loans.available > 0 ? { loans: moves.loans.available } : {};
  const all = {
    factory: structuredCloneJson(me.factoryLots),
    harbor: structuredCloneJson(me.harborLots),
  };
  const held = COLOR_LIST.reduce(
    (n, c) => n + [...all.factory, ...all.harbor].reduce((m, lot) => m + lot[c], 0),
    0,
  );
  /** The first `n` of the player's district containers, by lot. */
  const firstN = (n: number) => {
    const tile = { factory: emptyFactoryLots(), harbor: emptyHarborLots() };
    let left = n;
    for (const district of ["factory", "harbor"] as const) {
      all[district].forEach((lot, i) => {
        for (const c of COLOR_LIST) {
          const take = Math.min(left, lot[c]);
          const target = tile[district][i];
          if (target) target[c] += take;
          left -= take;
        }
      });
    }
    return tile;
  };
  const budgetCash = Math.min(moves.budget, 1000);
  for (const lot of [0, 1, 2] as const) {
    const cashOffer = offered.find((l) => l.lotKind === "container" && l.lot === lot);
    if (cashOffer) {
      if (cashOffer.minBid > 1) {
        out.push({
          kind: "callBank",
          lotKind: "container",
          lot,
          cash: cashOffer.minBid - 1,
          ...loans,
        });
      }
      if (moves.budget + 1 <= 1000) {
        out.push({ kind: "callBank", lotKind: "container", lot, cash: moves.budget + 1, ...loans });
      }
    } else {
      out.push({
        kind: "callBank",
        lotKind: "container",
        lot,
        cash: Math.max(1, budgetCash),
        ...loans,
      });
    }
    const containerOffer = offered.find((l) => l.lotKind === "cash" && l.lot === lot);
    if (containerOffer) {
      if (containerOffer.minBid > 1) {
        out.push({
          kind: "callBank",
          lotKind: "cash",
          lot,
          containers: firstN(containerOffer.minBid - 1),
        });
      }
      const more = structuredCloneJson(all);
      more.factory[0].red += 1;
      out.push({ kind: "callBank", lotKind: "cash", lot, containers: more });
    } else if (held > 0) {
      out.push({ kind: "callBank", lotKind: "cash", lot, containers: all });
    } else {
      out.push({ kind: "callBank", lotKind: "cash", lot, containers: firstN(0) });
    }
  }
  return out;
}

describe("legalMoves", () => {
  it("is consistent with validate along random games", () => {
    let checked = 0;
    fc.assert(
      fc.property(configArb, seedArb, (config, driverSeed) => {
        const rng = new Rng(driverSeed ^ 0x5bd1e995);
        playRandomGame(config, driverSeed, 250, (step) => {
          // Every move built from legalMoves validates...
          for (const choice of everyCandidateChoice(step.before, rng)) {
            const verdict = validate(step.before, step.decisionId, choice);
            if (!verdict.ok) throw new Error(`${JSON.stringify(choice)}: ${verdict.reason}`);
            checked += 1;
          }
          // ...and every move it leaves out is rejected.
          const turnOpen = step.before.openDecisions[0]?.kind === "turn";
          for (const choice of turnOpen ? excludedChoices(step.before) : []) {
            if (validate(step.before, step.decisionId, choice).ok) {
              throw new Error(`legalMoves omits a legal move: ${JSON.stringify(choice)}`);
            }
          }
          return resolve(step.before, step.decisionId, step.choice, "player").state;
        });
      }),
      { numRuns: 30 },
    );
    expect(checked).toBeGreaterThan(1000);
  }, 60_000);

  it("reports the parameters of a fresh turn", () => {
    const state = fixture();
    const containerLot = (lot: 0 | 1 | 2) => ({
      lotKind: "container" as const,
      lot,
      holder: null,
      currentBid: null,
      minBid: 1,
      loansNeeded: 0,
      containers: state.bank.containerLots[lot],
    });
    const cashLot = (lot: 0 | 1 | 2) => ({
      lotKind: "cash" as const,
      lot,
      holder: null,
      currentBid: null,
      minBid: 1,
      cash: lot + 1,
    });
    expect(legalMoves(state, 0)).toEqual({
      decisionId: 0,
      player: 0,
      actionsLeft: 2,
      cash: 20,
      budget: 40,
      loans: { outstanding: 0, available: 2, amount: 10 },
      takeLoan: { max: 2 },
      repayLoan: null,
      endTurn: true,
      build: {
        factory: { cost: 6, colors: COLOR_LIST.filter((c) => c !== "red"), loansNeeded: 0 },
        warehouse: { cost: 4, loansNeeded: 0 },
      },
      produce: {
        wage: 1,
        wageTo: 2,
        count: 1,
        sets: [["red"]],
        factorySpace: 1,
        loansNeeded: 0,
      },
      factoryPurchase: {
        harborSpace: 1,
        sellers: [
          {
            player: 1,
            lots: [
              { lot: 1, price: 2, containers: { red: 0, yellow: 0, green: 1, blue: 0, white: 0 } },
            ],
          },
          {
            player: 2,
            lots: [
              { lot: 1, price: 2, containers: { red: 0, yellow: 0, green: 0, blue: 1, white: 0 } },
            ],
          },
        ],
      },
      harborPurchase: null,
      bankLoad: null,
      reprice: ["factory", "harbor"],
      sail: {
        ocean: false,
        harbors: [
          { player: 1, lots: [] },
          { player: 2, lots: [] },
        ],
        bank: { holdingArea: { red: 0, yellow: 0, green: 0, blue: 0, white: 0 }, maxLoad: 0 },
        // An empty ship cannot deliver (R-RULE-4).
        island: false,
        shipSpace: 5,
      },
      callBank: {
        lots: [
          containerLot(0),
          cashLot(0),
          containerLot(1),
          cashLot(1),
          containerLot(2),
          cashLot(2),
        ],
        biddable: {
          factory: player(state, 0).factoryLots,
          harbor: player(state, 0).harborLots,
          count: 1,
        },
      },
    });
  });

  it("is null for a decision that is not open", () => {
    expect(legalMoves(fixture(), 5)).toBeNull();
  });
});
