import { expect, test } from "@playwright/test";

test("choose and play against the frozen entries without a game server", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) errors.push(r.url());
  });
  await page.goto("./?challenge=1");
  const seats = page.locator(".setup-seat select");
  await expect(seats).toHaveCount(3);
  const ranks = () =>
    seats.evaluateAll((nodes) => nodes.map((node) => (node as HTMLSelectElement).value));
  expect(await ranks()).toEqual(["1", "2", "3"]);
  await page.getByRole("button", { name: /Random players/ }).click();
  expect(new Set(await ranks()).size).toBe(3);
  await page.getByRole("button", { name: /All Opus/ }).click();
  expect(await ranks()).toEqual(["2", "1", "3"]);
  await seats.first().selectOption("1");
  expect(await ranks()).toEqual(["1", "2", "3"]);
  await page.getByLabel("Play speed").selectOption("100");
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.getByTestId("sea-map")).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("end-turn")).toBeVisible({ timeout: 20000 });
  const end = page.getByTestId("end-turn");
  const id = await end.getAttribute("data-decision");
  await end.click();
  await expect(page.locator(`[data-decision="${id}"]`)).toHaveCount(0);
  await expect(page.getByTestId("end-turn").or(page.getByTestId("composer")).first()).toBeVisible({
    timeout: 20000,
  });
  page.on("dialog", (d) => d.accept());
  await page.getByText("New table", { exact: true }).click();
  await expect(seats).toHaveCount(3);
  expect(errors).toEqual([]);
});
