import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { parseOptions } from "../src/config.js";

// Use the compiled entry points, including the child processes' parent watch.
const dist = "../dist";

test("configure a mixed game in the browser, close it and resume without retaining the key", async ({
  page,
  request,
}) => {
  const { runSetup }: typeof import("../src/setup.js") = await import(`${dist}/setup.js`);
  const { spawnChild }: typeof import("../src/process.js") = await import(`${dist}/process.js`);
  const cwd = mkdtempSync(join(tmpdir(), "launcher-setup-"));
  let output = "";
  const key = "synthetic-browser-test";
  const keyed: unknown[] = [];
  const otherKey = `${key}-override`;
  const expected = [
    ["agent-2", key, "example/alpha:free", "medium"],
    ["agent-3", otherKey, "other/model", "low"],
  ];
  let stop!: (reason: string) => void;
  const stopSignal = new Promise<string>((resolve) => {
    stop = resolve;
  });
  const running = runSetup(parseOptions(["--port", "0"]), {
    io: {
      cwd,
      env: { PATH: process.env.PATH },
      out: (line) => {
        output += line;
      },
    },
    stopSignal,
    spawn: (spec, attempt) => {
      // Observe the real Pi launch settings, but never contact a model.
      const { OPENROUTER_API_KEY, ...env } = spec.env;
      if (OPENROUTER_API_KEY)
        keyed.push([
          spec.name,
          OPENROUTER_API_KEY,
          env.CONTAINER_AGENT_MODEL,
          env.CONTAINER_AGENT_REASONING,
        ]);
      if (spec.env.CONTAINER_AGENT_DB && !spec.args.includes("--faux")) {
        return spawnChild({ ...spec, env, args: [...spec.args, "--faux"] }, attempt);
      }
      return spawnChild(spec, attempt);
    },
  });
  try {
    const pattern = /http:\/\/127\.0\.0\.1:\d+\/setup#token=[0-9a-f]+/;
    await expect.poll(() => pattern.test(output)).toBe(true);
    const link = new URL(pattern.exec(output)?.[0] ?? "");
    expect((await request.get(`${link.origin}/api/setup`)).status()).toBe(401);
    const headers = { Authorization: `Bearer ${link.hash.slice(7)}` };
    expect(
      (
        await request.post(`${link.origin}/api/start`, {
          headers: { ...headers, Origin: "https://example.com" },
          data: { opponents: ["pi", "merchant"] },
        })
      ).status(),
    ).toBe(403);
    await page.route("**/api/models", (route) =>
      route.fulfill({
        json: [
          { id: "example/alpha:free", name: "Alpha", tools: true, reasoning: true },
          { id: "other/beta", name: "Beta", tools: false, reasoning: false },
        ],
      }),
    );
    await page.goto(link.href);
    await expect(page.getByRole("heading", { name: "New game" })).toBeVisible();
    expect(page.url()).not.toContain("token");
    await page.getByRole("link", { name: "Tournament challenge" }).click();
    await page.getByRole("button", { name: /All Astra/ }).click();
    await page.getByRole("button", { name: "Start game" }).click();
    await expect(page.getByTestId("sea-map")).toBeVisible({ timeout: 15000 });
    expect(keyed).toHaveLength(0);
    await page.goto(`${link.origin}/setup`);
    await page.getByLabel("Your name").fill("Morgan");
    await page.getByLabel("Short").check();
    await page.getByRole("button", { name: "Add opponent" }).click();
    const third = page.getByLabel("Opponent 3", { exact: true });
    const password = page.getByLabel("OpenRouter API key");
    await expect(password).toHaveCount(0);
    await third.selectOption("pi");
    await expect(password).toHaveAttribute("type", "password");
    await password.fill(key);
    await third.selectOption("trader");
    await third.selectOption("pi");
    await expect(password).toHaveValue("");
    await page.getByLabel("Opponent 1").selectOption("monte-carlo");
    await page.getByText("Advanced settings").click();
    await page.getByLabel("Rollouts per move").fill("4");
    await page.getByLabel("Bid window").fill("20");
    await page.getByLabel("Reasoning").selectOption("low");
    await expect(password).toHaveAttribute("required", "");
    await page.getByRole("button", { name: "Add opponent" }).click();
    await page.getByLabel("Opponent 2", { exact: true }).selectOption("pi");
    await page.getByLabel("Opponent 4", { exact: true }).selectOption("pi");
    const firstPi = page.getByRole("region", { name: "Pi 1 · Opponent 2" });
    const secondPi = page.getByRole("region", { name: "Pi 2 · Opponent 3" });
    const thirdPi = page.getByRole("region", { name: "Pi 3 · Opponent 4" });
    const shared = page.getByLabel("Shared OpenRouter API key");
    await shared.fill(key);
    await secondPi.getByLabel("OpenRouter API key").fill(otherKey);
    await expect(page.locator("datalist option")).toHaveCount(2);
    await firstPi.getByLabel("Model").fill("other/beta");
    await expect(firstPi.getByText(/tool calling/)).toBeVisible();
    await firstPi.getByLabel("Model").fill("example/alpha:free");
    await firstPi.getByLabel("Reasoning").selectOption("medium");
    await secondPi.getByLabel("Model").fill("other/model");
    await thirdPi.getByLabel("Use scripted stand-in").check();
    await page.getByRole("button", { name: "Start game" }).scrollIntoViewIfNeeded();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Start game" }).scrollIntoViewIfNeeded();
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBe(390);
    await expect(page.getByRole("button", { name: "Start game" })).toBeInViewport();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Start game" }).click();
    await expect(page.getByTestId("sea-map")).toBeVisible({ timeout: 15000 });
    expect(keyed).toEqual(expected);
    const duplicate = await request.post(`${link.origin}/api/start`, {
      headers: { ...headers, Origin: link.origin },
      data: { opponents: ["trader", "merchant"] },
    });
    expect(duplicate.status()).toBe(400);
    const root = join(cwd, ".container-game");
    const games = readdirSync(root);
    const saved = readFileSync(join(root, games[0] ?? "", "game.json"), "utf8");
    expect(saved).not.toContain(key);
    expect(JSON.parse(saved)).toMatchObject({
      config: { players: 5, length: "short" },
      agents: {
        opponents: ["monte-carlo", "pi", "pi", "pi"],
        reasoning: "medium",
        piSeats: [
          { seat: 2, model: "example/alpha:free", reasoning: "medium", scripted: false },
          { seat: 3, model: "other/model", reasoning: "low", scripted: false },
          { seat: 4, scripted: true },
        ],
        monteCarloRollouts: 4,
      },
      deadlines: { bidWindowMs: 20000 },
    });
    await page.getByRole("link", { name: "Setup" }).click();
    await expect(page.getByRole("link", { name: "Return to game" })).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      key,
    );
    await page.getByRole("button", { name: "Save & close" }).click();
    await page.getByRole("button", { name: /Saved games/ }).click();
    await expect(page.getByText(/Morgan · Monte Carlo/)).toBeVisible();
    await expect(shared).toHaveValue("");
    await expect(secondPi.getByLabel("OpenRouter API key")).toHaveValue("");
    await expect(firstPi.getByLabel("Model")).toHaveValue("example/alpha:free");
    await expect(secondPi.getByLabel("Reasoning")).toHaveValue("low");
    await expect(thirdPi.getByLabel("Use scripted stand-in")).toBeChecked();
    await firstPi.getByLabel("Use scripted stand-in").check();
    await secondPi.getByLabel("OpenRouter API key").fill("new-session-key");
    await page.getByRole("button", { name: "Resume game" }).click();
    await expect(page.getByTestId("sea-map")).toBeVisible({ timeout: 15000 });
    expect(keyed).toEqual([...expected, ["agent-3", "new-session-key", "other/model", "low"]]);
    expect(output).not.toContain("new-session-key");
    expect(readdirSync(root)).toEqual(games);
    expect(output).not.toContain(key);
  } finally {
    stop("test complete");
    await running;
    rmSync(cwd, { force: true, recursive: true });
  }
});
