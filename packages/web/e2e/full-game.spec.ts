// A whole demo game to the final scoring ceremony: the scripted human plays a few real turns
// through the controls, then switches on "Auto-pass my turns" and the bots finish the game.

import { expect, test } from "@playwright/test";

test("a game runs to the final scoring ceremony, which shows every score and a winner", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("./?demo=1&seed=11&players=3&length=short&speed=turbo");
  await expect(page.getByTestId("sea-map")).toBeVisible();

  // Three turns by hand: produce when possible, then end the turn.
  for (let turn = 0; turn < 3; turn++) {
    const endTurn = page.getByTestId("end-turn");
    const composer = page.getByTestId("composer");
    await expect(endTurn.or(composer).first()).toBeVisible({ timeout: 30_000 });
    if (await composer.isVisible()) {
      // An out-of-turn decision (a bid, …): take the shown default.
      const primary = composer.locator(".modal-foot .btn-primary, [data-testid='seal-bid']");
      if (await primary.count()) await primary.first().click();
      else await composer.locator(".btn-primary").first().click();
      await expect(composer).toBeHidden({ timeout: 10_000 });
      turn--;
      continue;
    }
    const produce = page.getByTestId("action-produce");
    if (await produce.isEnabled()) {
      await produce.click();
      const confirm = composer.getByTestId("confirm");
      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(composer).toBeHidden({ timeout: 10_000 });
    }
    const id = await endTurn.getAttribute("data-decision");
    await endTurn.click();
    await expect(page.locator(`[data-decision="${id}"]`)).toHaveCount(0, { timeout: 10_000 });
  }

  // Then hand the rest to auto-pass.
  await page.getByTestId("auto-pass").check({ force: true });
  await expect(page.getByTestId("auto-pass")).toBeChecked();
  const ceremony = page.getByTestId("final-scoring");
  await expect(ceremony).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("show-all").click();
  await expect(page.getByTestId("winner")).toBeVisible();
  for (const seat of [0, 1, 2]) {
    await expect(page.getByTestId(`total-${seat}`)).toHaveAttribute("data-value", /^-?\d+$/);
    await expect(page.getByTestId(`rank-${seat}`)).toBeVisible();
  }
  const winners = (await page.getByTestId("winner").getAttribute("data-winners")) ?? "";
  expect(winners.split(",").length).toBeGreaterThan(0);
  // Back to the board and in again.
  await page.getByTestId("close-scoring").click();
  await expect(ceremony).toBeHidden();
  await page.getByTestId("open-scoring").click();
  await expect(page.getByTestId("winner")).toBeVisible();
  expect(errors).toEqual([]);
});
