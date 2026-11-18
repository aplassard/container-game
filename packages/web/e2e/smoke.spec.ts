import { expect, test } from "@playwright/test";

test("demo mode loads and a bot game progresses without console errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("./?demo=1&seed=42&players=3&speed=turbo&spectate=1&window=1000");
  await expect(page.getByTestId("sea-map")).toBeVisible();
  for (const seat of [0, 1, 2]) await expect(page.getByTestId(`board-${seat}`)).toBeVisible();
  await expect(page.getByTestId("connection")).toHaveText("Demo");
  const log = page.getByTestId("event-log").locator("li");
  await expect(async () => expect(await log.count()).toBeGreaterThan(30)).toPass({
    timeout: 30_000,
  });
  // Containers reach Container Island: someone's scoring area fills up.
  await expect(async () => {
    const boxes = await page.locator('[data-anchor^="island:"] .box').count();
    expect(boxes).toBeGreaterThan(0);
  }).toPass({ timeout: 60_000 });
  expect(errors).toEqual([]);
});

test("the built app without a token or demo flag explains how to join", async ({ page }) => {
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "No seat token" })).toBeVisible();
});
