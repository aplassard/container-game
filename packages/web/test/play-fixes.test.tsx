// Tests for the PR #13 follow-ups: each fails when its fix is reverted.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { HttpClient } from "../src/client/http.js";
import { LocalClient } from "../src/local/local-client.js";
import { GameSession } from "../src/store/session.js";
import { AmountInput } from "../src/ui/play/widgets.js";

async function flush(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function humanTurn(seed: number) {
  const client = new LocalClient({ seed, players: 3, botDelayMs: 0 });
  client.close();
  for (let i = 0; i < 300; i++) {
    const s = await client.getState();
    if (s.decisions.some((d) => d.kind === "turn")) break;
    client.step();
  }
  const session = new GameSession(client, { waitMs: 20 });
  render(<App session={session} demo={client} />);
  await flush();
  return { client, session };
}

describe("submitting", () => {
  it("treats already_resolved by the player with the same choice as success", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async (_id, choice) => ({
      status: "already_resolved",
      resolution: { choice, by: "player" },
    });
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("notice")).toBeNull();
    session.stop();
  });

  it("says so when already_resolved carries a different choice", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "player" },
    });
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush();
    expect(screen.getByTestId("notice").textContent).toMatch(/already made/);
    session.stop();
  });

  it("clears a rejection when the selection changes", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({ status: "rejected", reason: "Not like that." });
    fireEvent.click(screen.getByTestId("action-build"));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByTestId("confirm"));
    await flush();
    expect(screen.getByTestId("composer-error").textContent).toMatch(/Not like that/);
    const other = dialog.querySelectorAll<HTMLButtonElement>(
      ".choice-card:not([aria-pressed='true'])",
    );
    const target = [...other].find((b) => !b.disabled);
    if (!target) throw new Error("no other build choice");
    fireEvent.click(target);
    await flush();
    expect(screen.queryByTestId("composer-error")).toBeNull();
    session.stop();
  });

  it("keeps the focus where it is when sending fails (focus is set on open only)", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({ status: "error", message: "Down." });
    fireEvent.click(screen.getByTestId("action-build"));
    const confirm = within(screen.getByRole("dialog")).getByTestId("confirm");
    confirm.focus();
    fireEvent.click(confirm);
    await flush();
    expect(screen.getByTestId("composer-error")).toBeTruthy();
    expect(document.activeElement).toBe(confirm);
    session.stop();
  });

  it("keeps Tab inside the dialog", async () => {
    const { session } = await humanTurn(5);
    fireEvent.click(screen.getByTestId("action-build"));
    const dialog = screen.getByRole("dialog");
    const focusable = [...dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input")];
    const last = focusable[focusable.length - 1];
    const first = focusable[0];
    last?.focus();
    fireEvent.keyDown(last as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first as HTMLElement, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    // Controls Tab cannot reach are skipped: a disabled button (even one with a tabindex) and
    // hidden ones at the end of the dialog.
    const extra = document.createElement("div");
    extra.innerHTML =
      '<button type="button" tabindex="0" disabled>off</button>' +
      '<button type="button" hidden>hidden</button>' +
      '<button type="button" style="display: none">none</button>' +
      '<span aria-hidden="true"><button type="button">aria</button></span>';
    dialog.append(extra);
    last?.focus();
    fireEvent.keyDown(last as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first as HTMLElement, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    extra.remove();
    session.stop();
  });
});

function Harness({ seen }: { seen: number[] }) {
  const [v, setV] = useState(1);
  return (
    <AmountInput
      value={v}
      min={1}
      max={34}
      cash={20}
      onChange={(n) => {
        seen.push(n);
        setV(n);
      }}
    />
  );
}

describe("the amount field", () => {
  it("accepts typing 12 from an emptied field", async () => {
    const seen: number[] = [];
    const r = render(<Harness seen={seen} />);
    const input = r.getByTestId("amount-input") as HTMLInputElement;
    const user = userEvent.setup();
    await user.clear(input);
    expect(input.value).toBe("");
    await user.type(input, "12");
    await user.tab();
    expect(seen[seen.length - 1]).toBe(12);
    expect(input.value).toBe("12");
  });
});

describe("POST timeout", () => {
  it("gives up on a hung POST and retries", async () => {
    let calls = 0;
    const hang: typeof fetch = (_input, init) => {
      calls++;
      if (calls === 2) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "accepted", seq: 3 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    };
    const client = new HttpClient({
      token: "t",
      fetch: hang,
      submitRetryMs: [0],
      submitTimeoutMs: 30,
    });
    expect(await client.submit(1, { kind: "endTurn" })).toEqual({ status: "accepted", seq: 3 });
    expect(calls).toBe(2);
  });
});

describe("sealed envelopes", () => {
  it("never carry an amount before the reveal", async () => {
    const { AuctionStage } = await import("../src/ui/AuctionStage.js");
    const { GameProvider, makeGameInfo } = await import("../src/ui/context.js");
    const { emptyCounts } = await import("../src/game/counts.js");
    const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0 });
    client.close();
    const s = await client.getState();
    s.view.delivery = {
      seller: 1,
      phase: "bidding",
      cargo: { ...emptyCounts(), red: 1 },
      closesAt: null,
      // As the engine serves it: another bidder's status is sealed (null), ours is shown.
      bidders: [0, 2].map((p) => ({
        player: p,
        hasBid: p === 0 ? false : null,
        bid: null,
        inRunoff: false,
        hasRunoffBid: false,
        runoffBid: null,
      })),
      runoffBidders: [],
      finalists: [],
    };
    const r = render(
      <GameProvider value={makeGameInfo(s)}>
        <AuctionStage events={[]} />
      </GameProvider>,
    );
    const env2 = r.getByTestId("stage-envelope-2");
    expect(env2.textContent).not.toMatch(/\$0/);
    // The other bidder is "in private": neither waiting nor sealed (R-AUC-7).
    expect(env2.dataset.look).toBe("private");
    expect(env2.className).not.toMatch(/env-sealed/);
    expect(env2.getAttribute("aria-label")).toMatch(/in private until the reveal/);
    const mine = r.getByTestId("stage-envelope-0");
    expect(mine.dataset.look).toBe("waiting");
    expect(mine.getAttribute("aria-label")).toMatch(/your bid is not sealed yet/);
    r.unmount();
  });

  it("show your own sealed bid, and the others the same whatever they did", async () => {
    const { envelopeLook } = await import("../src/ui/AuctionStage.js");
    const other = {
      player: 2,
      hasBid: null,
      bid: null,
      inRunoff: false,
      hasRunoffBid: false,
      runoffBid: null,
    };
    // Another bidder's envelope depends on nothing but the (sealed) view.
    expect(envelopeLook(other, false, null)).toEqual({
      look: "private",
      label: "bidding in private until the reveal",
      state: "in private",
    });
    const me = { ...other, player: 0, hasBid: true };
    expect(envelopeLook(me, true, { bid: 7, runoffBid: null })).toMatchObject({
      look: "sealed",
      state: "yours: $7",
    });
    expect(envelopeLook({ ...other, bid: 3 }, false, null).look).toBe("open");
  });
});

describe("the seizure dialog", () => {
  it("lists each set of containers once; the order is a second step", async () => {
    const { fixtureClient } = await import("../src/local/fixtures.js");
    const client = fixtureClient("seizure", 0);
    if (!client) throw new Error("no seizure fixture");
    client.close();
    const session = new GameSession(client, { waitMs: 20 });
    render(<App session={session} demo={client} />);
    await flush(80);
    const dialog = screen.getByRole("dialog");
    const setButtons = [
      ...dialog.querySelectorAll<HTMLElement>(
        '[data-testid^="seizure-"]:not([data-testid^="seizure-order"]):not([data-testid="seizure-confirm"])',
      ),
    ];
    const sets = setButtons.map((b) => b.getAttribute("aria-label"));
    const setIds = setButtons.map((b) => b.dataset.testid ?? "");
    expect(sets.length).toBeGreaterThan(0);
    expect(new Set(sets).size).toBe(sets.length);
    // Step 2 offers each payment order once, starting on the engine default.
    const state = await client.getState();
    const d = state.decisions.find((x) => x.kind === "seizure");
    if (d?.kind !== "seizure") throw new Error("no seizure decision");
    const defaultIndex = d.moves.choices.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(d.moves.default),
    );
    const orderButtons = () => [
      ...dialog.querySelectorAll<HTMLElement>('[data-testid^="seizure-order-"]'),
    ];
    const pressed = orderButtons().find((b) => b.getAttribute("aria-pressed") === "true");
    if (orderButtons().length > 0)
      expect(pressed?.dataset.testid).toBe(`seizure-order-${defaultIndex}`);
    let withOrders = 0;
    for (const id of setIds) {
      fireEvent.click(within(dialog).getByTestId(id));
      const orders = orderButtons().map((b) => {
        const i = Number(b.dataset.testid?.slice("seizure-order-".length));
        return d.moves.choices[i]?.paymentOrder.join(",");
      });
      if (orders.length > 0) withOrders += 1;
      expect(new Set(orders).size, id).toBe(orders.length);
    }
    expect(withOrders).toBeGreaterThan(0);
    session.stop();
  });
});

describe("an unconfirmed choice", () => {
  it("says it is checking and refreshes the state instead of claiming it was not sent", async () => {
    const { client, session } = await humanTurn(5);
    let states = 0;
    const realState = client.getState.bind(client);
    client.getState = async () => {
      states++;
      return realState();
    };
    client.submit = async () => ({
      status: "error",
      message: "Cannot reach the game server.",
      unconfirmed: true,
    });
    const before = states;
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush(80);
    expect(screen.getByTestId("composer-error").textContent).toMatch(/could not confirm/);
    expect(screen.getByTestId("composer-error").textContent).not.toMatch(/was not sent/);
    expect(states).toBeGreaterThan(before);
    session.stop();
  });
});
