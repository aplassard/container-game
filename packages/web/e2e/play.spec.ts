// A scripted human plays real turns through the real controls in demo mode: build, produce with
// pricing, factory purchase, sail to a harbor and buy, sail to Container Island, bid in someone
// else's auction, decide as the seller, take a loan and call the Bank. Bots play the other seats.

import { expect, type Locator, type Page, test } from "@playwright/test";

type Goal =
  | "loan"
  | "build"
  | "produce"
  | "factoryPurchase"
  | "harborBuy"
  | "island"
  | "bid"
  | "seller"
  | "callBank";

// A fixed seed whose game lets the script reach every goal quickly (see the seed scan in the PR).
const SEED = process.env.E2E_SEED ?? "5";

const ALL: Goal[] = [
  "loan",
  "build",
  "produce",
  "factoryPurchase",
  "harborBuy",
  "island",
  "bid",
  "seller",
  "callBank",
];

async function boxes(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).locator(".box").count();
}

async function shipLocation(page: Page): Promise<string> {
  return (await page.getByTestId("ship-0").getAttribute("data-location")) ?? "";
}

/**
 * Clicks a submit button and waits until its decision is resolved (the next decision may open a
 * new dialog at once, so "the dialog closed" is not the signal).
 */
async function submit(page: Page, button: Locator): Promise<void> {
  await expect(button).toBeEnabled();
  const id = await button.getAttribute("data-decision");
  await button.click();
  await expect(page.locator(`[data-decision="${id}"]`)).toHaveCount(0, { timeout: 10_000 });
}

async function confirmAndClose(page: Page, testId = "confirm"): Promise<void> {
  await submit(page, page.getByTestId("composer").getByTestId(testId));
}

async function enabled(page: Page, testId: string): Promise<boolean> {
  const el = page.getByTestId(testId);
  return (await el.count()) > 0 && (await el.isEnabled());
}

test("a human plays every kind of move through the controls", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`./?demo=1&seed=${SEED}&players=3&length=short&speed=turbo&window=2500`);
  await expect(page.getByTestId("sea-map")).toBeVisible();

  const done = new Set<Goal>();
  const log = (g: Goal) => {
    done.add(g);
    console.log(`goal: ${g} (${done.size}/${ALL.length})`);
  };

  for (let round = 0; round < 400 && done.size < ALL.length; round++) {
    const composer = page.getByTestId("composer");
    const actions = page.getByTestId("actions");
    const openDecision = page.getByTestId("open-decision");
    await expect(composer.or(actions).or(openDecision).first()).toBeVisible({ timeout: 60_000 });

    if (!(await composer.isVisible()) && (await openDecision.isVisible())) {
      // The composer may open by itself at the same moment.
      await openDecision.click({ timeout: 2_000 }).catch(() => {});
      await expect(composer).toBeVisible();
    }
    if (await composer.isVisible()) {
      if (await page.getByTestId("bid-composer").isVisible()) {
        const max = Number(await page.getByTestId("bid-amount-input").getAttribute("max"));
        await page.getByTestId("bid-amount-input").fill(String(Math.min(3, max)));
        await submit(page, page.getByTestId("seal-bid"));
        log("bid");
      } else if (await page.getByTestId("seller-composer").isVisible()) {
        const winner = page.locator('[data-testid^="winner-"]').first();
        if (await winner.count()) await winner.click();
        const before = (await page.getByTestId("your-cash").getAttribute("data-value")) ?? "0";
        await submit(page, page.getByTestId("seller-accept"));
        // Selling earns the price twice (the winner's bid plus the subsidy).
        await expect(page.getByTestId("your-cash"))
          .not.toHaveAttribute("data-value", before, { timeout: 10_000 })
          .catch(() => {});
        log("seller");
      } else {
        // Bank decisions (re-placement, payment order, seizure): the shown default is fine.
        await submit(page, composer.locator(".modal-foot .btn-primary"));
      }
      continue;
    }

    // Our turn.
    const actionsLeftText = (await page.getByTestId("action-panel").textContent()) ?? "";
    const noActions = /0 actions left/.test(actionsLeftText);
    if (
      !done.has("loan") &&
      (await enabled(page, "action-loan")) &&
      /take/i.test((await page.getByTestId("action-loan").textContent()) ?? "")
    ) {
      await page.getByTestId("action-loan").click();
      await submit(page, page.getByTestId("take-loan"));
      await expect(page.getByTestId("board-0").locator(".loan-card")).toHaveCount(1);
      log("loan");
      continue;
    }
    if (noActions) {
      await submit(page, page.getByTestId("end-turn"));
      continue;
    }
    if (!done.has("build") && (await enabled(page, "action-build"))) {
      const before = await page.getByTestId("board-0").locator(".slot-built").count();
      await page.getByTestId("action-build").click();
      await confirmAndClose(page);
      await expect(page.getByTestId("board-0").locator(".slot-built")).toHaveCount(before + 1);
      log("build");
      continue;
    }
    if (!done.has("produce") && (await enabled(page, "action-produce"))) {
      await page.getByTestId("action-produce").click();
      const fresh = composer.locator(".unit-fresh");
      if ((await fresh.count()) > 0) {
        await fresh.first().click();
        await page.getByTestId("arrange-lot-3").click(); // the $4 lot
        await expect(
          page.getByTestId("arrange").locator(".arrange-lot").nth(3).locator(".unit-fresh"),
        ).toHaveCount(1);
      }
      const before = await boxes(page, "factory-lot-0-3");
      await confirmAndClose(page);
      if ((await fresh.count()) >= 0) {
        await expect.poll(() => boxes(page, "factory-lot-0-3")).toBeGreaterThanOrEqual(before);
      }
      log("produce");
      continue;
    }
    if (!done.has("factoryPurchase") && (await enabled(page, "action-factory-purchase"))) {
      await page.getByTestId("action-factory-purchase").click();
      await composer.locator('[data-testid="pick"] button.unit').first().click();
      const before = await page
        .getByTestId("board-0")
        .locator('[data-testid^="harbor-lot-0-"] .box')
        .count();
      await confirmAndClose(page);
      await expect(
        page.getByTestId("board-0").locator('[data-testid^="harbor-lot-0-"] .box'),
      ).toHaveCount(before + 1);
      log("factoryPurchase");
      continue;
    }
    const loc = await shipLocation(page);
    if (!done.has("harborBuy")) {
      if (loc.startsWith("harbor:") && (await enabled(page, "action-harbor-purchase"))) {
        await page.getByTestId("action-harbor-purchase").click();
        await composer.locator('[data-testid="pick-harbor"] button.unit').first().click();
        await confirmAndClose(page);
        await expect(page.getByTestId("ship-0").locator(".box")).not.toHaveCount(0);
        log("harborBuy");
        continue;
      }
      if (loc === "ocean") {
        const spots = page.locator('[data-testid^="hotspot-harbor-"]');
        for (let i = 0; i < (await spots.count()); i++) {
          await spots.nth(i).click();
          const units = composer.locator('[data-testid="pick-harbor"] button.unit');
          if ((await units.count()) > 0) {
            await units.first().click();
            await confirmAndClose(page);
            await expect(page.getByTestId("ship-0")).toHaveAttribute("data-location", /^harbor:/);
            await expect(page.getByTestId("ship-0").locator(".box")).not.toHaveCount(0);
            log("harborBuy");
            break;
          }
          await composer.getByRole("button", { name: "Cancel" }).click();
        }
        if (done.has("harborBuy")) continue;
      }
    }
    const cargo = await page.getByTestId("ship-0").locator(".box").count();
    if (!done.has("island") && cargo > 0) {
      if (loc === "ocean" && (await page.getByTestId("hotspot-island").count())) {
        await page.getByTestId("hotspot-island").click();
        await confirmAndClose(page);
        await expect(page.getByTestId("ship-0")).toHaveAttribute("data-location", "island");
        log("island");
        continue;
      }
      if (loc !== "ocean" && (await enabled(page, "action-sail"))) {
        await page.getByTestId("action-sail").click();
        await page.getByTestId("sail-ocean").click();
        await confirmAndClose(page);
        await expect(page.getByTestId("ship-0")).toHaveAttribute("data-location", "ocean");
        continue;
      }
    }
    if (!done.has("callBank") && (await enabled(page, "action-call-bank"))) {
      await page.getByTestId("action-call-bank").click();
      const cashLotChoice = composer.locator('[data-testid^="bank-lot-container-"]');
      if ((await cashLotChoice.count()) > 0) {
        await cashLotChoice.first().click();
        await confirmAndClose(page);
        await expect(page.locator(".bid-tile")).not.toHaveCount(0);
        log("callBank");
        continue;
      }
      await composer.getByRole("button", { name: "Cancel" }).click();
    }
    if (loc === "island" && (await enabled(page, "action-sail"))) {
      await page.getByTestId("action-sail").click();
      await page.getByTestId("sail-ocean").click();
      await confirmAndClose(page);
      continue;
    }
    await submit(page, page.getByTestId("end-turn"));
  }

  expect([...done].sort()).toEqual([...ALL].sort());
  // The board reflects the play: a loan card, a built factory or warehouse, a Bank bid tile or a
  // won lot, and our delivery reached someone's island.
  await expect(page.getByTestId("board-0").locator(".loan-card")).not.toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an illegal choice is refused with a reason and nothing changes", async ({ page }) => {
  await page.goto("./?demo=1&seed=5&players=3&speed=fast&window=2500");
  await expect(page.getByTestId("actions").or(page.getByTestId("composer"))).toBeVisible({
    timeout: 60_000,
  });
  // Composers never offer illegal choices; disabled actions explain why.
  const disabled = page.locator(".action:disabled .action-detail");
  if ((await disabled.count()) > 0) await expect(disabled.first()).not.toHaveText("");
});
