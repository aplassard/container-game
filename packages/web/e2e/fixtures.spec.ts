// The rare decisions, reached through the demo fixtures: each dialog opens by itself, shows the
// choice and is accepted by the engine.

import { expect, test } from "@playwright/test";

for (const [fixture, confirm] of [
  ["returnPlacement", "return-confirm"],
  ["bankPlacement", "bank-placement-confirm"],
  ["seizure", "seizure-confirm"],
] as const) {
  test(`the ${fixture} dialog opens and its choice is accepted`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.goto(`./?demo=1&fixture=${fixture}&speed=slow`);
    const composer = page.getByTestId("composer");
    await expect(composer).toBeVisible({ timeout: 20_000 });
    const button = composer.getByTestId(confirm);
    await expect(button).toBeEnabled();
    const id = await button.getAttribute("data-decision");
    await button.click();
    await expect(page.locator(`[data-decision="${id}"]`)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId("composer-error")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("in a delivery auction the other bidders bid in private until the round's fixed close", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("./?demo=1&fixture=deliveryBid&speed=slow&window=9000");
  const stage = page.getByTestId("auction-stage");
  await expect(stage).toHaveAttribute("data-phase", "bidding", { timeout: 20_000 });
  const others = stage.locator(
    '[data-testid^="stage-envelope-"]:not([data-testid="stage-envelope-0"])',
  );
  const mine = page.getByTestId("stage-envelope-0");
  await expect(mine).toHaveAttribute("data-look", "waiting");
  // Everyone sees when the round closes (R-AUC-7): a fixed time, never earlier.
  const clock = page.getByTestId("stage-closes");
  await expect(clock).toContainText(/closes in \d+s/);
  const closesAt = Date.parse((await clock.getAttribute("data-closes-at")) ?? "");
  expect(Number.isFinite(closesAt)).toBe(true);
  // While the round is open, every other envelope looks the same, whether its bot has bid or not
  // (the bots bid on their own clock meanwhile).
  const looks = async () =>
    others.evaluateAll((els) => els.map((e) => e.getAttribute("data-look")));
  expect(await others.count()).toBe(2);
  expect(await looks()).toEqual(["private", "private"]);
  const composer = page.getByTestId("composer");
  if (!(await composer.isVisible())) await page.getByTestId("open-decision").click();
  await expect(page.getByTestId("bid-window")).toContainText(/This round closes in \d+s/);
  await page.getByTestId("bid-amount-input").fill("0");
  await page.getByTestId("seal-bid").click();
  await expect(page.getByTestId("stage-sealed-note")).toContainText(
    /Your bid is sealed — the round closes in \d+s/,
  );
  // Ours is sealed; the bots bid within a few seconds, but the round stays closed to view until
  // its window ends: only then do the others open, all at once.
  await expect
    .poll(
      async () => {
        const phase = await stage.getAttribute("data-phase");
        const theirs = await looks();
        if (phase === "bidding") {
          expect(await mine.getAttribute("data-look")).toBe("sealed");
          expect(theirs).toEqual(["private", "private"]);
          return "open";
        }
        return "closed";
      },
      { timeout: 30_000 },
    )
    .toBe("closed");
  // (The page polls; allow for the clock's rounding.)
  expect(Date.now()).toBeGreaterThanOrEqual(closesAt - 300);
  await expect(mine).toHaveAttribute("data-look", "open");
});

test("the finished fixture opens on the final scoring", async ({ page }) => {
  await page.goto("./?demo=1&fixture=finished");
  await expect(page.getByTestId("final-scoring")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("show-all").click();
  await expect(page.getByTestId("winner")).toBeVisible();
});
