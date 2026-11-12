import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Color,
  emptyFactoryLots,
  emptyHarborLots,
  type GameState,
  legalMoves,
  resolve,
  type TurnChoice,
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
  // Call Bank on a lot that is not offered, with the smallest bid that could be legal there; and
  // one less than the minimum on an offered lot.
  const offered = moves.callBank?.lots ?? [];
  const tile = {
    factory: structuredCloneJson(me.factoryLots),
    harbor: structuredCloneJson(me.harborLots),
  };
  for (const lot of [0, 1, 2] as const) {
    const cashOffer = offered.find((l) => l.lotKind === "container" && l.lot === lot);
    const minCash = cashOffer?.minBid ?? 1;
    out.push({
      kind: "callBank",
      lotKind: "container",
      lot,
      cash: cashOffer ? minCash - 1 : Math.min(me.cash, Math.max(minCash, me.cash)),
    });
    const containerOffer = offered.find((l) => l.lotKind === "cash" && l.lot === lot);
    if (!containerOffer) out.push({ kind: "callBank", lotKind: "cash", lot, containers: tile });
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
          return resolve(step.before, step.decisionId, step.choice).state;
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
      reprice: ["factory", "harbor"],
      sail: {
        ocean: false,
        harbors: [
          { player: 1, lots: [] },
          { player: 2, lots: [] },
        ],
        bank: { holdingArea: { red: 0, yellow: 0, green: 0, blue: 0, white: 0 }, maxLoad: 0 },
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
