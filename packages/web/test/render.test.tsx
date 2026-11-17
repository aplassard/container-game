import { act, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App, opponentsInOrder } from "../src/App.js";
import { LocalClient } from "../src/local/local-client.js";
import { GameSession } from "../src/store/session.js";
import { GameProvider, makeGameInfo } from "../src/ui/context.js";
import { PlayerStatus } from "../src/ui/PlayerStatus.js";
import { domMismatches } from "./dom-check.js";

async function flush(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("spectator rendering", () => {
  it("shows the sea map, every board, the supply, the secret card and the log", async () => {
    const client = new LocalClient({ seed: 21, players: 4, botDelayMs: 0, autoplayHuman: true });
    client.close();
    for (let i = 0; i < 80; i++) client.step();
    const session = new GameSession(client, { waitMs: 20 });
    render(<App session={session} demo={client} />);
    await flush();
    expect(screen.getByTestId("sea-map")).toBeTruthy();
    for (const seat of [0, 1, 2, 3]) {
      expect(screen.getByTestId(`board-${seat}`)).toBeTruthy();
      expect(screen.getByTestId(`ship-${seat}`)).toBeTruthy();
      expect(screen.getByTestId(`plot-${seat}`)).toBeTruthy();
    }
    // Own cash is shown, everyone else's is hidden.
    const s = await client.getState();
    expect(screen.getByTestId("your-cash").dataset.value).toBe(String(s.view.you.cash));
    for (const seat of [1, 2, 3]) {
      expect(within(screen.getByTestId(`board-${seat}`)).getByText("$ ?")).toBeTruthy();
    }
    expect(screen.getByText("Secret scoring card")).toBeTruthy();
    expect(screen.getByTestId("supply").textContent).toContain("Supply");
    const log = screen.getByTestId("event-log");
    expect(log.querySelectorAll("li").length).toBeGreaterThan(5);
    expect(log.textContent).not.toContain("undefined");
    expect(screen.getByTestId("turn-indicator").textContent).toMatch(/turn/);
    session.stop();
  });

  it("shows exactly what the view holds, for 3, 4 and 5 players over a game", async () => {
    for (const players of [3, 4, 5] as const) {
      const client = new LocalClient({
        seed: 30 + players,
        players,
        botDelayMs: 0,
        autoplayHuman: true,
      });
      client.close();
      for (const steps of [40, 120]) {
        for (let i = 0; i < steps; i++) client.step();
        const session = new GameSession(client, { waitMs: 10 });
        const r = render(<App session={session} demo={client} />);
        await flush();
        const s = await client.getState();
        expect(domMismatches(r.container, s.view, s.you)).toEqual([]);
        session.stop();
        r.unmount();
      }
    }
  });

  it("follows the game as the bots play", async () => {
    const client = new LocalClient({ seed: 8, players: 3, botDelayMs: 0, autoplayHuman: true });
    const session = new GameSession(client, { waitMs: 20 });
    render(<App session={session} demo={client} />);
    await waitFor(() => expect(session.getState().eventSeq).toBeGreaterThan(0));
    const first = session.getState().eventSeq;
    // The bots keep playing: the latest event number grows (generous timeout under load).
    await waitFor(() => expect(session.getState().eventSeq).toBeGreaterThan(first), {
      timeout: 10_000,
    });
    await waitFor(() =>
      expect(screen.getByTestId("event-log").querySelectorAll("li").length).toBeGreaterThan(1),
    );
    session.stop();
    client.close();
  });

  it("orders opponents clockwise from the viewer", () => {
    const players = [0, 1, 2, 3, 4].map((id) => ({ id }) as never);
    expect(opponentsInOrder(players, 2).map((p: { id: number }) => p.id)).toEqual([3, 4, 0, 1]);
  });
});

describe("agent deadlines", () => {
  it("draws the thinking ring only when the server sent a deadline", async () => {
    const client = new LocalClient({ seed: 3, players: 3, botDelayMs: 0, autoplayHuman: true });
    client.close();
    let snap = await client.getState();
    for (let i = 0; i < 200 && snap.view.waitingFor.length === 0; i++) {
      client.step();
      snap = await client.getState();
    }
    const waiting = snap.view.waitingFor[0];
    if (!waiting) throw new Error("no bot decision open");
    const withDeadline = structuredClone(snap);
    const without = structuredClone(snap);
    for (const w of without.view.waitingFor) w.deadline = null;
    const first = withDeadline.view.waitingFor[0];
    if (first) first.deadline = new Date(Date.now() + 45_000).toISOString();
    const a = render(
      <GameProvider value={makeGameInfo(without)}>
        <PlayerStatus player={waiting.player} />
      </GameProvider>,
    );
    expect(a.queryByTestId("deadline-ring")).toBeNull();
    a.unmount();
    const b = render(
      <GameProvider value={makeGameInfo(withDeadline)}>
        <PlayerStatus player={waiting.player} />
      </GameProvider>,
    );
    expect(b.getByTestId("deadline-ring").textContent).toMatch(/4[45]s/);
    b.unmount();
  });
});
