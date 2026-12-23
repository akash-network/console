import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { EXCHANGE } from "./api-stub/accounts";
import { HOLDER } from "./api-stub/addresses";

test.describe("Accounts", () => {
  test("opens from the explorer menu and shows how the AKT is spread", async ({ page }) => {
    await page.goto("/explorer");
    await page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Accounts" }).click();
    const groups = page.getByRole("table", { name: "Accounts by size" }).getByRole("row");

    await expect(page).toHaveURL(/\/accounts$/);
    await expect(page.getByRole("region", { name: "Accounts with AKT" })).toContainText("1,130,042");
    await expect(page.getByRole("region", { name: "Held by the largest 10", exact: true })).toContainText("50.00%");
    await expect(page.getByRole("region", { name: "Held by the largest 1,000" })).toContainText("90.00%");
    await expect(groups).toHaveText([
      /^Each holds/,
      /^1M AKT or more2240.00M AKT80.00%$/,
      /^1 to 1M AKT4057.00M AKT19.00%$/,
      /^Less than 1 AKT1,130,0003.00M AKT1.00%$/
    ]);
    await expect(page.getByText("As of block 30,074,277, Dec 22, 2026, 18:16 UTC.")).toBeVisible();
  });

  test("ranks the largest holders with the parts of what they hold", async ({ page }) => {
    await page.goto("/accounts");

    await expect(holders(page).nth(1)).toHaveText(/^1Example Exchangeakash1exchan…eexch099.00M AKT——99.00M AKT.*33.00%$/);
    await expect(holders(page).nth(2)).toHaveText(/^2akash1holder…older010.00M AKT45.00M AKT5.00M AKT60.00M AKT.*20.00%$/);
    await expect(holders(page).nth(1).getByRole("link", { name: "Example Exchange" })).toHaveAttribute("href", new RegExp(`/addresses/${EXCHANGE}`));
    await expect(holders(page).nth(1).getByRole("link")).toHaveAttribute("title", EXCHANGE);
  });

  test("shows more holders on request until there are no more", async ({ page }) => {
    await page.goto("/accounts");
    await expect(holders(page)).toHaveCount(51);

    await page.getByRole("button", { name: "Show more holders" }).click();

    await expect(holders(page)).toHaveCount(61);
    await expect(holders(page).last()).toContainText(/^60/);
    await expect(page.getByRole("button", { name: "Show more holders" })).toBeHidden();
  });

  test("lists addresses without names while the names cannot be loaded", async ({ page }) => {
    await page.route("**/explorer/v1/address-names", route => route.fulfill({ status: 503, json: {} }));
    await page.goto("/accounts");

    await expect(holders(page).nth(1).getByRole("link")).toHaveText("akash1exchan…eexch0");
  });

  test("says so when the accounts have not been ranked yet", async ({ page }) => {
    await page.route("**/explorer/v1/account-distribution", route => route.fulfill({ status: 404, json: {} }));
    await page.goto("/accounts");

    await expect(page.getByText("The accounts have not been ranked yet.")).toBeVisible();
    await expect(page.getByRole("table")).toBeHidden();
  });

  test("offers a retry when the accounts cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/account-distribution", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/accounts");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(holders(page).nth(1)).toContainText("Example Exchange");
  });

  test("follows how many accounts are active and says what counts", async ({ page }) => {
    await page.goto("/accounts");
    await page.getByRole("navigation", { name: "Accounts" }).getByRole("link", { name: "Active accounts" }).click();
    const panel = page.getByRole("region", { name: "Active accounts" });

    await expect(page).toHaveURL(/\/accounts\/active$/);
    await expect(panel.getByRole("img", { name: "Latest value 535" })).toBeVisible();
    await panel.getByRole("button", { name: "Monthly" }).click();
    await expect(panel.getByRole("img", { name: "Latest value 12,013" })).toBeVisible();
    await panel.getByRole("button", { name: "New" }).click();
    await expect(panel.getByRole("img", { name: "Latest value 17" })).toBeVisible();
    await expect(panel).toContainText("An account is active when it signs a transaction, so receiving tokens doesn't count.");
  });

  test("marks the section on an account's own page", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Accounts" })).toHaveAttribute("aria-current", "page");
  });

  test("does not exist while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));

    for (const path of ["/accounts", "/accounts/active"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    }
  });
});

function holders(page: Page) {
  return page.getByRole("table", { name: "Largest holders" }).getByRole("row");
}
