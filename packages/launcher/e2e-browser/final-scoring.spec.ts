// One command starts a 3-player game and the human plays it to final scoring in the browser:
// `node packages/launcher/dist/main.js` with scripted agents, the printed link opened in Chromium,
// a few real moves through the controls, then "Auto-pass my turns" until the ceremony.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = join(ROOT, "packages/launcher/dist/main.js");
// The fixed opening below (produce, build, end the turn, then auto-pass) is known to work with
// seed 1. Another UI_SEED may allow neither a produce nor a build in the opening, and a passive
// human among scripted agents can then stall the game. A human who only passes keeps its cash, so
// that is not the dead economy that ends a game (docs/RULINGS.md R-RULE-36); nor is the seat idle
// (R-RULE-37): auto-pass submits its passes itself, and the human has no deadline.
const SEED = process.env.UI_SEED ?? "1";

interface Scores {
  players: { player: number; total: number }[];
  ranking: number[];
  winners: number[];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

async function enabled(page: Page, testId: string): Promise<boolean> {
  const el = page.getByTestId(testId);
  return (
    (await el.count()) > 0 &&
    (await el
      .first()
      .isEnabled()
      .catch(() => false))
  );
}

/** Clicks a submit button and waits until its decision is resolved. */
async function submit(page: Page, button: Locator): Promise<void> {
  const id = await button.getAttribute("data-decision");
  await button.click({ timeout: 5_000 });
  if (id) {
    await expect(page.locator(`[data-decision="${id}"]`)).toHaveCount(0, { timeout: 15_000 });
  }
}

test("one command, a browser, a game played to the final scoring ceremony", async ({ page }) => {
  // CONTAINER_E2E_DIR: where CI collects a failed run's game directory and logs.
  const root = process.env.CONTAINER_E2E_DIR ?? tmpdir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, "launcher-ui-"));
  let out = "";
  let ok = false;
  const launcher: ChildProcess = spawn(
    process.execPath,
    [
      MAIN,
      "--fake-agents",
      "--length",
      "short",
      "--seed",
      SEED,
      "--port",
      "0",
      "--data",
      join(dir, "game"),
      "--agent-deadline-ms",
      "4000",
    ],
    {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  launcher.stdout?.setEncoding("utf8").on("data", (d: string) => {
    out += d;
  });
  launcher.stderr?.setEncoding("utf8").on("data", (d: string) => {
    out += d;
  });
  const exited = new Promise<number | null>((r) => launcher.once("exit", (code) => r(code)));
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await expect.poll(() => /#token=[0-9a-f]+/.test(out), { timeout: 30_000 }).toBe(true);
    const url = /http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]+/.exec(out)?.[0] ?? "";
    const base = url.slice(0, url.indexOf("/#"));
    const token = url.slice(url.indexOf("=") + 1);

    await page.goto(url);
    await expect(page.getByTestId("sea-map")).toBeVisible({ timeout: 15_000 });
    // The UI takes the token out of the address bar at once.
    expect(page.url()).not.toContain("token");
    expect(page.url()).not.toContain(token);

    // A few real moves through the controls, in a fixed order so the game is the same every run:
    // answer whatever is asked (a sealed bid, a dialog), then on the first turn produce, build,
    // and end the turn.
    const composer = page.getByTestId("composer");
    const done = new Set<string>();
    const start = Date.now();
    while (!done.has("end-turn") && Date.now() - start < 60_000) {
      if (await composer.isVisible()) {
        if (await page.getByTestId("bid-composer").isVisible()) {
          const input = page.getByTestId("bid-amount-input");
          const max = Number((await input.getAttribute("max")) ?? "0");
          await input.fill(String(Math.min(2, max)));
          await submit(page, page.getByTestId("seal-bid"));
          done.add("bid");
        } else {
          const primary = composer.locator(".modal-foot .btn-primary");
          if ((await primary.count()) > 0 && (await primary.isEnabled())) {
            await submit(page, primary);
            done.add("dialog");
          } else await page.waitForTimeout(200);
        }
        continue;
      }
      if (await page.getByTestId("open-decision").isVisible()) {
        await page.getByTestId("open-decision").click({ timeout: 2_000 });
        continue;
      }
      if (await page.getByTestId("actions").isVisible()) {
        const next = ["action-produce", "action-build"].find((a) => !done.has(a));
        if (next) {
          done.add(next); // tried once, whether or not it was possible
          if (!(await enabled(page, next))) continue;
          await page.getByTestId(next).click({ timeout: 2_000 });
          const confirm = composer.getByTestId("confirm");
          if ((await confirm.count()) > 0 && (await confirm.isEnabled())) {
            await submit(page, confirm);
            done.add(`${next}:ok`);
          } else await page.keyboard.press("Escape");
          continue;
        }
        if (await enabled(page, "end-turn")) {
          await submit(page, page.getByTestId("end-turn"));
          done.add("end-turn");
        }
        continue;
      }
      await page.waitForTimeout(150);
    }
    expect(done.has("end-turn")).toBe(true);
    expect(done.has("action-produce:ok") || done.has("action-build:ok")).toBe(true);

    // Auto-pass the rest. A decision dialog may be open: close it first. The checkbox may be
    // covered by its styled track, so click the label when a direct check is not possible.
    if (await composer.isVisible()) await page.keyboard.press("Escape");
    await expect(composer).toBeHidden();
    const toggle = page.getByTestId("auto-pass");
    await toggle
      .check({ timeout: 3_000 })
      .catch(() => page.getByText("Auto-pass my turns").click());
    await expect(toggle).toBeChecked();

    const ceremony = page.getByTestId("final-scoring");
    await expect(ceremony).toBeVisible({ timeout: Number(process.env.UI_WAIT_MS ?? 120_000) });
    const winner = page.getByTestId("winner");
    await expect(winner).toBeVisible({ timeout: 30_000 });
    await expect(winner).not.toBeEmpty();

    // The ceremony, the server and the launcher agree on the totals and the winners.
    const res = await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${token}` } });
    const state = (await res.json()) as {
      phase: string;
      scores: Scores;
      you: number;
      seats: { seat: number; name: string }[];
    };
    expect(state.phase).toBe("finished");
    for (const p of state.scores.players) {
      await expect(page.getByTestId(`total-${p.player}`)).toHaveAttribute(
        "data-value",
        String(p.total),
      );
    }
    expect(await winner.getAttribute("data-winners")).toBe(state.scores.winners.join(","));
    // What the player sees: each total once its count-up has finished, and the headline.
    for (const p of state.scores.players) {
      const money = `${p.total < 0 ? "−" : ""}$${Math.abs(p.total)}`;
      await expect(page.getByTestId(`total-${p.player}`)).toHaveText(money, { timeout: 10_000 });
    }
    const nameOf = (p: number) => state.seats.find((s) => s.seat === p)?.name ?? `Player ${p + 1}`;
    const names = state.scores.winners.map(nameOf);
    const headline =
      names.length > 1
        ? `Shared victory: ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
        : state.scores.winners[0] === state.you
          ? "You win!"
          : `${names[0]} wins`;
    await expect(winner).toHaveText(headline);
    await expect.poll(() => /game finished/.test(out), { timeout: 10_000 }).toBe(true);
    const block = out.slice(out.indexOf("game finished"));
    const printed = [...block.matchAll(/^ {4}(.+?)\s+(-?\d+)( {2}<- winner)?$/gm)].map((m) => ({
      name: m[1]?.trim(),
      total: Number(m[2]),
      winner: Boolean(m[3]),
    }));
    const byName = state.scores.players.map((p) => ({
      name: state.seats[p.player]?.name,
      total: p.total,
      winner: state.scores.winners.includes(p.player),
    }));
    expect(printed).toHaveLength(byName.length);
    expect(new Set(printed.map((p) => JSON.stringify(p)))).toEqual(
      new Set(byName.map((p) => JSON.stringify(p))),
    );
    expect(printed.map((p) => p.total)).toEqual(
      [...printed.map((p) => p.total)].sort((a, b) => b - a),
    );

    expect(errors).toEqual([]);

    // Ctrl-C: the launcher exits 0 and leaves no child behind.
    const run = JSON.parse(readFileSync(join(dir, "game", "run.json"), "utf8")) as {
      children: Record<string, number>;
    };
    const pids = Object.values(run.children);
    expect(pids.length).toBeGreaterThan(0);
    launcher.kill("SIGINT");
    expect(await exited).toBe(0);
    await expect.poll(() => pids.filter(alive), { timeout: 10_000 }).toEqual([]);
    ok = true;
  } finally {
    if (launcher.exitCode === null && launcher.signalCode === null) launcher.kill("SIGKILL");
    if (ok) rmSync(dir, { recursive: true, force: true });
    else
      console.log(`launcher output:\n${out.replace(/token=[0-9a-f]+/g, "token=…")}\nkept: ${dir}`);
  }
});
