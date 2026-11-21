import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureClient } from "../src/local/fixtures.js";
import { Ceremony } from "../src/ui/Ceremony.js";
import { GameProvider, makeGameInfo } from "../src/ui/context.js";

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
});

describe("the final-scoring ceremony", () => {
  it("keeps Tab inside it", async () => {
    // Full motion, so the ceremony opens with two controls: "Show all" and "See the board".
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    const client = fixtureClient("finished", 0);
    if (!client) throw new Error("no finished fixture");
    client.close();
    const s = await client.getState();
    if (!s.scores) throw new Error("no scores");
    const scores = s.scores;
    render(
      <>
        <button type="button">before</button>
        <GameProvider value={makeGameInfo(s)}>
          <Ceremony scores={scores} onClose={() => {}} />
        </GameProvider>
        <button type="button">after</button>
      </>,
    );
    await act(async () => {});
    const dialog = screen.getByTestId("final-scoring");
    const first = screen.getByTestId("show-all");
    const last = screen.getByTestId("close-scoring");
    const user = userEvent.setup();
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    first.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(last);
  });

  it("says in one line when the game ended because no one could act any more", async () => {
    const client = fixtureClient("finished", 0);
    if (!client) throw new Error("no finished fixture");
    client.close();
    const s = await client.getState();
    if (!s.scores) throw new Error("no scores");
    const scores = s.scores;
    const { unmount } = render(
      <GameProvider value={makeGameInfo(s)}>
        <Ceremony scores={scores} instant onClose={() => {}} />
      </GameProvider>,
    );
    await act(async () => {});
    expect(screen.queryByTestId("end-reason")).toBeNull();
    unmount();
    const { unmount: unmount2 } = render(
      <GameProvider value={makeGameInfo(s)}>
        <Ceremony scores={scores} endReason="deadEconomy" instant onClose={() => {}} />
      </GameProvider>,
    );
    await act(async () => {});
    expect(screen.getByTestId("end-reason").textContent).toBe(
      "The game ended early: no one could act any more.",
    );
    unmount2();
    render(
      <GameProvider value={makeGameInfo(s)}>
        <Ceremony scores={scores} endReason="idleSeats" instant onClose={() => {}} />
      </GameProvider>,
    );
    await act(async () => {});
    expect(screen.getByTestId("end-reason").textContent).toBe(
      "The game ended early: the players still taking their turns could not act any more.",
    );
  });
});
