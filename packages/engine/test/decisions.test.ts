import { describe, expect, it } from "vitest";
import { createGame, findViolations, type GameState, type SeizureLocation } from "../src/index.js";
import {
  addAuction,
  expectOnly,
  expectValid,
  game,
  openOnly,
  player,
  tileOf,
  withContainerBid,
} from "./helpers.js";

describe("game phases", () => {
  it("accepts a finished game with no open decisions", () => {
    const state = openOnly(game());
    state.phase = "finished";
    state.turn.gameEndTriggered = true;
    expectValid(state);
  });

  it("rejects a finished game with an open decision", () => {
    const state = game();
    state.phase = "finished";
    state.turn.gameEndTriggered = true;
    expectOnly(state, "decisions");
  });

  it("accepts the game-end sequence waiting for a Bank placement", () => {
    const state = openOnly(withContainerBid(game()), { id: 1, kind: "bankPlacement", player: 2 });
    state.phase = "ending";
    state.turn.gameEndTriggered = true;
    expectValid(state);
  });

  it("rejects the game-end sequence with a turn decision or with nothing open", () => {
    const withTurn = game();
    withTurn.phase = "ending";
    withTurn.turn.gameEndTriggered = true;
    expectOnly(withTurn, "decisions");
    const empty = openOnly(game());
    empty.phase = "ending";
    empty.turn.gameEndTriggered = true;
    expectOnly(empty, "decisions");
  });
});

describe("turn state", () => {
  it("accepts Produce and Call Bank as the two actions", () => {
    const state = game();
    Object.assign(state.turn, { actionsUsed: 2, produced: true, calledBank: true });
    expectValid(state);
  });

  it("rejects Produce or Call Bank without a used action", () => {
    const produced = game();
    produced.turn.produced = true;
    expectOnly(produced, "turn");
    const both = game();
    Object.assign(both.turn, { actionsUsed: 1, produced: true, calledBank: true });
    expectOnly(both, "turn");
  });

  it("rejects actions taken before the actions step", () => {
    const state = openOnly(game(), {
      id: 1,
      kind: "seizure",
      player: 2,
      defaulter: 0,
      locations: ["factory"],
    });
    player(state, 0).loans = 2;
    Object.assign(state.turn, { step: "interest", actionsUsed: 1 });
    expectOnly(state, "turn");
  });

  it("rejects a turn decision before the actions step", () => {
    const state = game();
    state.turn.step = "bankAuctions";
    expectOnly(state, "decisions");
  });

  it("rejects Call Bank in a turn that won a Bank auction", () => {
    const state = game();
    Object.assign(state.turn, { actionsUsed: 1, calledBank: true });
    expectValid(state);
    state.turn.wonBankAuction = true;
    expect(findViolations(state).map((v) => v.message)).toEqual([
      "Call Bank in a turn that won a Bank auction or triggered the game end (pg. 12, 18)",
    ]);
  });

  it("rejects one player holding both bid tiles (5 players)", () => {
    const state = createGame({ players: 5, length: "short", seed: 4 });
    const p = player(state, 1);
    const color = p.factories[0] ?? "red";
    p.factoryLots[1][color] -= 1;
    p.reserveTokens.factory[1] = 1;
    const containers = tileOf();
    containers.factory[1][color] = 1;
    addAuction(state, { lotKind: "cash", lot: 0, holder: 1, containers });
    p.cash -= 2;
    addAuction(state, { lotKind: "container", lot: 0, holder: 1, cash: 2 });
    expectOnly(state, "bankAuctions");
    const ok = state.bank.auctions[1];
    if (ok) ok.holder = 2;
    player(state, 2).cash -= 2;
    p.cash += 2;
    expectValid(state);
  });
});

describe("bankPlacement decisions", () => {
  it("accepts the container-tile holder at its turn start", () => {
    const state = openOnly(withContainerBid(game()), { id: 1, kind: "bankPlacement", player: 2 });
    Object.assign(state.turn, { activePlayer: 2, step: "bankAuctions" });
    expectValid(state);
  });

  it("rejects an owner without the container bid tile", () => {
    const state = openOnly(game(), { id: 1, kind: "bankPlacement", player: 0 });
    state.turn.step = "bankAuctions";
    expectOnly(state, "decisions");
  });

  it("rejects the holder in its own actions step", () => {
    const state = openOnly(withContainerBid(game()), { id: 1, kind: "bankPlacement", player: 2 });
    // Step stays "actions"; it took the tile this turn, so it may hold it there.
    Object.assign(state.turn, { activePlayer: 2, calledBank: true, actionsUsed: 1 });
    expectOnly(state, "decisions");
  });

  it("rejects the holder outside its turn start", () => {
    const state = openOnly(withContainerBid(game()), { id: 1, kind: "bankPlacement", player: 2 });
    state.turn.step = "bankAuctions"; // player 0's turn start, not player 2's
    expectOnly(state, "decisions");
  });
});

describe("seizure decisions", () => {
  /** Player 0 defaults with 2 loans; player 2, on its right, decides. */
  function seizure(locations: SeizureLocation[]): GameState {
    const state = openOnly(game(), { id: 1, kind: "seizure", player: 2, defaulter: 0, locations });
    player(state, 0).loans = 2;
    state.turn.step = "interest";
    return state;
  }

  it("accepts seizures in pg. 17 order, re-evaluated after each one", () => {
    expectValid(seizure(["factory"]));
    const state = seizure(["scoringArea", "factory"]);
    state.supply.containers.white -= 1;
    player(state, 0).scoringArea.white = 1;
    expectValid(state);
  });

  it("rejects locations out of pg. 17 order or beyond what is there", () => {
    const outOfOrder = seizure(["factory", "scoringArea"]);
    outOfOrder.supply.containers.white -= 1;
    player(outOfOrder, 0).scoringArea.white = 1;
    expectOnly(outOfOrder, "decisions");
    expectOnly(seizure(["factory", "factory"]), "decisions");
    // Three containers: more than the 2 loans whose interest can go unpaid.
    const three = seizure(["scoringArea", "scoringArea", "factory"]);
    three.supply.containers.white -= 2;
    player(three, 0).scoringArea.white = 2;
    expectOnly(three, "decisions");
    expectOnly(seizure(["ship"]), "decisions");
    expectOnly(seizure([]), "decisions");
  });

  it("does not count tile containers as seizable (R-RULE-12d)", () => {
    const state = openOnly(withContainerBid(game()), {
      id: 1,
      kind: "seizure",
      player: 1,
      defaulter: 2,
      locations: ["factory"],
    });
    player(state, 2).loans = 2;
    Object.assign(state.turn, { activePlayer: 2, step: "interest" });
    expectOnly(state, "decisions");
  });

  it("rejects a defaulter below the loan limit, or an owner not on its right", () => {
    const noLoans = seizure(["factory"]);
    player(noLoans, 0).loans = 1;
    expectOnly(noLoans, "decisions");
    const wrongOwner = seizure(["factory"]);
    const d = wrongOwner.openDecisions[0];
    if (d) d.player = 1;
    expectOnly(wrongOwner, "decisions");
  });

  it("rejects the reviewer probe: no loans, owned by the defaulter itself", () => {
    const state = seizure(["factory"]);
    player(state, 0).loans = 0;
    const d = state.openDecisions[0];
    if (d) d.player = 0;
    expectOnly(state, "decisions");
  });

  it("rejects a seizure outside the defaulter's interest step", () => {
    const state = seizure(["factory"]);
    state.turn.step = "actions";
    expectOnly(state, "decisions");
  });
});

describe("turn-start steps", () => {
  const messages = (state: GameState): string[] => findViolations(state).map((v) => v.message);

  it("wait in a step only for that step's decision (R-PROTO-7, R-PROTO-8)", () => {
    const interest = game();
    interest.turn.step = "interest";
    expect(messages(interest)).toContain(
      "the turn is paused in the interest step without a seizure decision",
    );
    const bankAuctions = game();
    bankAuctions.turn.step = "bankAuctions";
    expect(messages(bankAuctions)).toContain(
      "the turn is paused in the bankAuctions step without a bankPlacement decision",
    );
  });

  it("do not apply once the game is over", () => {
    const state = openOnly(game());
    state.phase = "finished";
    state.turn.gameEndTriggered = true;
    state.turn.step = "interest";
    expectValid(state);
  });
});

describe("returnPlacement decisions", () => {
  /** Player 1 was outbid in player 0's turn; its red container is back in harbor lot $2. */
  function returned(): GameState {
    const state = game();
    state.supply.containers.red -= 1;
    player(state, 1).harborLots[0].red = 1;
    const back = tileOf();
    back.harbor[0].red = 1;
    return openOnly(state, { id: 1, kind: "returnPlacement", player: 1, returned: back });
  }

  it("accepts the outbid player with the returned containers in its lots", () => {
    expectValid(returned());
  });

  it("rejects returned containers that are not in the owner's lots", () => {
    const state = returned();
    player(state, 1).harborLots[0].red = 0;
    player(state, 1).harborLots[1].red = 1;
    expectOnly(state, "decisions");
  });

  it("rejects the active player as owner, or nothing returned", () => {
    const own = returned();
    own.turn.activePlayer = 1;
    expectOnly(own, "decisions");
    const nothing = openOnly(game(), {
      id: 1,
      kind: "returnPlacement",
      player: 1,
      returned: tileOf(),
    });
    expectOnly(nothing, "decisions");
  });
});

describe("decision bookkeeping", () => {
  it("rejects duplicate ids and owners who are not players", () => {
    expectOnly(
      openOnly(game(), { id: 1, kind: "turn", player: 0 }, { id: 1, kind: "turn", player: 0 }),
      "decisions",
    );
    const state = game();
    state.openDecisions = [{ id: 0, kind: "turn", player: 7 }];
    expectOnly(state, "decisions");
  });
});
