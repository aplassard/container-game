import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { LocalClient } from "../src/local/local-client.js";
import { GameSession } from "../src/store/session.js";

async function flush(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/** A demo game with the human to move: bots are stepped by hand. */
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

describe("playing through the controls", () => {
  it("loads a Bank win while already docked and leaves the second action available", async () => {
    const client = new LocalClient({ seed: 2026, players: 3, human: 1, paused: true });
    client.force(0, { kind: "callBank", lotKind: "container", lot: 0, cash: 1 });
    client.force(1, { kind: "sail", to: "bank" });
    for (const id of [2, 3, 4]) client.force(id, { kind: "endTurn" });
    const session = new GameSession(client, { waitMs: 20 });
    render(<App session={session} demo={client} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /Load at Bank/ }));
    const dialog = within(screen.getByRole("dialog"));
    const confirm = dialog.getByTestId("confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "One blue more" }));
    fireEvent.click(confirm);
    await flush(80);
    const view = client.viewOf(1);
    expect(view.players[1]?.holdingArea).toMatchObject({ blue: 0, yellow: 1 });
    expect(view.players[1]?.ship).toMatchObject({ location: "bank", cargo: { blue: 1 } });
    expect(view.turn.actionsUsed).toBe(1);
    expect(view.you.cash).toBe(19);
    expect((screen.getByTestId("action-sail") as HTMLButtonElement).disabled).toBe(false);
    session.stop();
  });

  it("lists every action, enables only legal ones and explains the others", async () => {
    const { session } = await humanTurn(5);
    const panel = screen.getByTestId("action-panel");
    for (const id of [
      "action-build",
      "action-produce",
      "action-factory-purchase",
      "action-harbor-purchase",
      "action-sail",
      "action-reprice",
      "action-call-bank",
    ]) {
      expect(within(panel).getByTestId(id)).toBeTruthy();
    }
    const harbor = screen.getByTestId("action-harbor-purchase") as HTMLButtonElement;
    expect(harbor.disabled).toBe(true);
    expect(harbor.textContent).toMatch(/Dock|actions/);
    session.stop();
  });

  it("builds through the composer and the board updates from the events", async () => {
    const { client, session } = await humanTurn(5);
    const before = screen.getByTestId("board-0").querySelectorAll(".slot-built").length;
    fireEvent.click(screen.getByTestId("action-build"));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByTestId("confirm"));
    await flush(80);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("board-0").querySelectorAll(".slot-built").length).toBe(before + 1);
    expect(client.viewOf(0).players[0]?.factories.length ?? 0).toBeGreaterThan(0);
    session.stop();
  });

  it("produces with a chosen price lot", async () => {
    const { client, session } = await humanTurn(5);
    if (!(screen.getByTestId("action-produce") as HTMLButtonElement).disabled) {
      fireEvent.click(screen.getByTestId("action-produce"));
      const dialog = screen.getByRole("dialog");
      const fresh = dialog.querySelector(".unit-fresh");
      expect(fresh).not.toBeNull();
      if (fresh) fireEvent.click(fresh);
      fireEvent.click(within(dialog).getByTestId("arrange-lot-0"));
      fireEvent.click(within(dialog).getByTestId("confirm"));
      await flush(80);
      const lots = client.viewOf(0).players[0]?.factoryLots;
      const inFirst = lots ? Object.values(lots[0]).reduce((a, b) => a + b, 0) : 0;
      expect(inFirst).toBeGreaterThan(0);
    }
    session.stop();
  });

  it("shows a server rejection inline and keeps the composer open", async () => {
    const { client, session } = await humanTurn(5);
    // Make the server refuse: the bots move first, so the turn decision id is stale.
    const realSubmit = client.submit.bind(client);
    client.submit = async () => ({ status: "rejected", reason: "the harbor master says no" });
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush();
    expect(screen.getByTestId("composer-error").textContent).toContain("the harbor master says no");
    expect(screen.getByRole("dialog")).toBeTruthy();
    client.submit = realSubmit;
    session.stop();
  });

  it("turns already_resolved into a notice", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "timeout" },
    });
    fireEvent.click(screen.getByTestId("end-turn"));
    await flush();
    expect(screen.getByTestId("notice").textContent).toMatch(/Too late/);
    session.stop();
  });

  it("disables the confirm button while a choice is being sent", async () => {
    const { client, session } = await humanTurn(5);
    let release: () => void = () => {};
    const real = client.submit.bind(client);
    client.submit = (id, choice) =>
      new Promise((resolve) => {
        release = () => void real(id, choice).then(resolve);
      });
    fireEvent.click(screen.getByTestId("action-build"));
    const confirm = within(screen.getByRole("dialog")).getByTestId("confirm") as HTMLButtonElement;
    fireEvent.click(confirm);
    await flush();
    expect(confirm.disabled).toBe(true);
    expect((screen.getByTestId("end-turn") as HTMLButtonElement).disabled).toBe(true);
    release();
    await flush(80);
    expect(screen.queryByRole("dialog")).toBeNull();
    session.stop();
  });

  it("keeps the dialog open with the message when sending fails", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({ status: "error", message: "The game server is restarting." });
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("composer-error").textContent).toMatch(/restarting/);
    session.stop();
  });

  it("closes the dialog when the decision was already resolved by a timeout", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({
      status: "already_resolved",
      resolution: { choice: { kind: "endTurn" }, by: "timeout" },
    });
    fireEvent.click(screen.getByTestId("action-build"));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("confirm"));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("notice").textContent).toMatch(/Too late/);
    session.stop();
  });

  it("stops and says so when the seat link is refused while sending", async () => {
    const { client, session } = await humanTurn(5);
    client.submit = async () => ({ status: "auth" });
    fireEvent.click(screen.getByTestId("end-turn"));
    await flush();
    expect(session.getState().status).toBe("auth");
    expect(screen.getByText(/not valid/)).toBeTruthy();
  });
});
