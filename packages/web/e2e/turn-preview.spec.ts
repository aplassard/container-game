import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("./?demo=1&seed=5&players=3&speed=fast");
  await expect(page.getByTestId("actions")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
});

test("opponents show occupied prices and the full board keeps every lot", async ({ page }) => {
  const mine = page.getByTestId("board-0");
  const opponent = page.getByTestId("board-1");
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 720 });
    await expect(opponent.getByText("Factory", { exact: true })).toBeVisible();
    await expect(opponent.getByText("Warehouse", { exact: true })).toBeVisible();
    await expect(opponent.locator(".lot:visible")).toHaveCount(1);
    await expect(opponent.locator(".lot:visible .lot-price")).toHaveText("$2");
    await expect(opponent.getByText("Empty", { exact: true })).toBeVisible();
    await expect(mine.locator(".district-harbor .lot:visible")).toHaveCount(5);
    await expect(mine.locator(".district-factory .lot:visible")).toHaveCount(4);
    const top = await mine.locator(".district-harbor").boundingBox();
    const bottom = await mine.locator(".district-factory").boundingBox();
    expect(top && bottom && top.y + top.height <= bottom.y).toBe(true);
    await expect(mine).toBeInViewport({ ratio: 1 });
  }
});

test("turn previews point to legal lots, production, building and sailing targets", async ({
  page,
}) => {
  const rail = page.locator(".rail");
  await expect(rail.getByTestId("turn-indicator")).toHaveText(/Your turn.*2 actions left/);
  await expect(page.getByTestId("your-cash")).toHaveCount(1);
  await expect(page.getByTestId("board-0").getByTestId("your-cash")).toBeVisible();
  await expect(rail.locator(".card-row")).toHaveCount(5);
  expect(await rail.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(await page.getByTestId("event-log").evaluate((el) => el.clientHeight)).toBeGreaterThan(40);

  const stock = page.getByTestId("factory-lot-1-1");
  await page.getByTestId("action-factory-purchase").hover();
  await expect(stock).toHaveCSS("outline-style", "solid");
  await expect(page.getByTestId("factory-lot-1-0")).toHaveCSS("outline-style", "none");
  await expect(page.getByTestId("factory-lot-0-1")).toHaveCSS("outline-style", "none");
  await page.getByTestId("action-build").hover();
  await expect(stock).toHaveCSS("outline-style", "none");
  await expect(
    page.getByTestId("board-0").locator(".district-factory .slot-open").first(),
  ).toHaveCSS("outline-style", "solid");
  await page.getByTestId("action-call-bank").hover();
  await expect(page.getByTestId("bank-container-lot-0")).toHaveCSS("outline-style", "solid");
  await page.mouse.move(1, 1);
  await page.getByTestId("action-build").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("action-produce")).toBeFocused();
  await expect(page.getByTestId("board-0").locator(".district-factory .district-head")).toHaveCSS(
    "outline-style",
    "solid",
  );

  const routes = page.locator(".sail-route");
  await page.getByTestId("action-sail").hover();
  await expect(routes).toHaveCount(3);
  await expect(routes.first()).toHaveCSS("opacity", "1");
  await expect(page.getByTestId("hotspot-island")).toHaveCount(0);
  const harbor = page.getByTestId("hotspot-harbor-1");
  await expect(harbor).toHaveText("Odessa");
  await harbor.click();
  await expect(page.getByTestId("sail-harbor-1")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("confirm").click();
  await expect(routes).toHaveCount(1);
  await expect(page.getByTestId("hotspot-ocean")).toHaveText("Open sea");
});

test("drag and keyboard repricing remain local until confirmation", async ({ page }) => {
  const original = page.getByTestId("factory-lot-0-1").locator(".box");
  const unit = page.getByTestId("arrange-unit-0");
  await page.getByTestId("action-reprice").click();
  await expect(unit).toHaveAccessibleName(/at \$2/);
  // Cross the intervening lots so Chromium dispatches dragover before releasing.
  await unit.dragTo(page.getByRole("group", { name: "$4 lot" }), { steps: 12 });
  await expect(unit).toHaveAccessibleName(/at \$4/);
  await expect(original).toHaveCount(1);
  await unit.press("ArrowLeft");
  await expect(unit).toHaveAccessibleName(/at \$3/);
  await page.getByTestId("confirm").click();
  await expect(original).toHaveCount(0);
  await expect(page.getByTestId("factory-lot-0-2").locator(".box")).toHaveCount(1);
});
