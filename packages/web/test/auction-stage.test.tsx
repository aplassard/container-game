import type { DeliveryView, GameEvent } from "@container/engine";
import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SeqEvent, StateSnapshot } from "../src/client/api.js";
import { lastSettledAuction } from "../src/game/auction.js";
import { emptyCounts } from "../src/game/counts.js";
import { LocalClient } from "../src/local/local-client.js";
import { AuctionStage } from "../src/ui/AuctionStage.js";
import { GameProvider, makeGameInfo } from "../src/ui/context.js";

let seq = 0;
function ev(e: GameEvent): SeqEvent {
  seq += 1;
  return { ...e, seq, at: "2026-01-01T00:00:00Z" };
}
const all = { to: "all" } as const;

function auction(seller: number, color: "red" | "blue", winner: number, price: number): SeqEvent[] {
  const cargo = { ...emptyCounts(), [color]: 1 };
  const bidders = [0, 1, 2].filter((p) => p !== seller);
  return [
    ev({ type: "deliveryStarted", seller, cargo, bidders, visibility: all } as GameEvent),
    ev({
      type: "bidsRevealed",
      seller,
      bids: bidders.map((p) => ({ player: p, amount: p === winner ? price : 1 })),
      visibility: all,
    } as GameEvent),
    ev({
      type: "deliverySettled",
      action: "accept",
      seller,
      winner,
      price,
      subsidy: price,
      containers: cargo,
      to: winner,
      refunds: [],
      visibility: all,
    } as GameEvent),
  ];
}

describe("the settled auction on stage", () => {
  it("comes from the last auction's own events when two settle in one page", () => {
    const events = [...auction(1, "red", 2, 5), ...auction(2, "blue", 0, 14)];
    const s = lastSettledAuction(events);
    expect(s?.view.seller).toBe(2);
    expect(s?.view.cargo.blue).toBe(1);
    expect(s?.view.cargo.red).toBe(0);
    expect(s?.result.action === "accept" && s.result.winner).toBe(0);
    // The envelopes are open: the bids were revealed.
    expect(s?.view.bidders.every((b) => b.bid !== null)).toBe(true);
    // An auction that started after the last settlement means nothing lingers.
    const open = [
      ...events,
      ev({
        type: "deliveryStarted",
        seller: 0,
        cargo: emptyCounts(),
        bidders: [1, 2],
        visibility: all,
      } as GameEvent),
    ];
    expect(lastSettledAuction(open)).toBeNull();
  });

  it("keeps the runoff bids in the lingering result", () => {
    const cargo = { ...emptyCounts(), red: 1 };
    const events = [
      ev({
        type: "deliveryStarted",
        seller: 1,
        cargo,
        bidders: [2, 0],
        visibility: all,
      } as GameEvent),
      ev({
        type: "bidsRevealed",
        seller: 1,
        bids: [
          { player: 2, amount: 5 },
          { player: 0, amount: 5 },
        ],
        visibility: all,
      } as GameEvent),
      ev({ type: "runoffStarted", seller: 1, players: [2, 0], visibility: all } as GameEvent),
      ev({
        type: "runoffRevealed",
        seller: 1,
        bids: [
          { player: 2, amount: 1, total: 6 },
          { player: 0, amount: 3, total: 8 },
        ],
        visibility: all,
      } as GameEvent),
      ev({
        type: "deliverySettled",
        action: "accept",
        seller: 1,
        winner: 0,
        price: 8,
        subsidy: 8,
        containers: cargo,
        to: 0,
        refunds: [],
        visibility: all,
      } as GameEvent),
    ];
    const s = lastSettledAuction(events);
    expect(s?.view.runoffBidders).toEqual([2, 0]);
    expect(s?.view.bidders).toEqual([
      { player: 2, hasBid: true, bid: 5, inRunoff: true, hasRunoffBid: true, runoffBid: 1 },
      { player: 0, hasBid: true, bid: 5, inRunoff: true, hasRunoffBid: true, runoffBid: 3 },
    ]);
  });

  it("never mixes the auction it last drew with a newer result", async () => {
    const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0 });
    client.close();
    const base = await client.getState();
    const first = auction(1, "red", 2, 5);
    const live: DeliveryView = {
      seller: 1,
      phase: "bidding",
      cargo: { ...emptyCounts(), red: 1 },
      closesAt: null,
      bidders: [0, 2].map((p) => ({
        player: p,
        hasBid: false,
        bid: null,
        inRunoff: false,
        hasRunoffBid: false,
        runoffBid: null,
      })),
      runoffBidders: [],
      finalists: [],
    };
    const during: StateSnapshot = structuredClone(base);
    during.view.delivery = live;
    const r = render(
      <GameProvider value={makeGameInfo(during)}>
        <AuctionStage events={first.slice(0, 1)} />
      </GameProvider>,
    );
    // Then the first auction settles AND a whole second one opens and settles before a render.
    const after: StateSnapshot = structuredClone(base);
    after.view.delivery = null;
    const events = [...first, ...auction(2, "blue", 0, 14)];
    await act(async () => {
      r.rerender(
        <GameProvider value={makeGameInfo(after)}>
          <AuctionStage events={events} />
        </GameProvider>,
      );
    });
    const stage = r.getByTestId("auction-stage");
    expect(stage.textContent).toContain("sold to");
    expect(stage.textContent).toContain("$14");
    expect(stage.querySelector(".stage-seller")?.textContent).toMatch(/Kestrel|Bramble|Odessa/);
    expect(stage.querySelector(".stage-seller")?.textContent).toContain(
      makeGameInfo(after).nameOf(2),
    );
    expect(r.getByTestId("stage-envelope-0").className).toContain("env-open");
    r.unmount();
  });

  it("shows everyone the round's close time; after your bid, that it is sealed until then", async () => {
    const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0 });
    client.close();
    const base = await client.getState();
    const closesAt = new Date(Date.now() + 42_000).toISOString();
    const live: DeliveryView = {
      seller: 1,
      phase: "bidding",
      cargo: { ...emptyCounts(), red: 1 },
      closesAt,
      bidders: [0, 2].map((p) => ({
        player: p,
        hasBid: p === 0 ? true : null,
        bid: null,
        inRunoff: false,
        hasRunoffBid: false,
        runoffBid: null,
      })),
      runoffBidders: [],
      finalists: [],
    };
    const s: StateSnapshot = structuredClone(base);
    s.view.delivery = live;
    s.view.you.delivery = { bid: 0, runoffBid: null, escrow: 0 };
    const r = render(
      <GameProvider value={makeGameInfo(s)}>
        <AuctionStage events={[]} />
      </GameProvider>,
    );
    expect(r.getByTestId("stage-closes").textContent).toMatch(/closes in (41|42)s/);
    expect(r.getByTestId("stage-closes").getAttribute("data-closes-at")).toBe(closesAt);
    expect(r.getByTestId("stage-sealed-note").textContent).toMatch(
      /Your bid is sealed — the round closes in (41|42)s/,
    );
    // Not revealed early: the other envelope stays private.
    expect(r.getByTestId("stage-envelope-2").getAttribute("data-look")).toBe("private");
    r.unmount();
  });

  it("does not replay an auction that was already over before the page loaded", async () => {
    const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0 });
    client.close();
    const s = await client.getState();
    s.view.delivery = null;
    const r = render(
      <GameProvider value={makeGameInfo(s)}>
        <AuctionStage events={auction(1, "red", 2, 5)} />
      </GameProvider>,
    );
    expect(r.queryByTestId("auction-stage")).toBeNull();
    r.unmount();
  });
});
