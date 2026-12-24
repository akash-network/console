import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { HOLDER, UNUSED_ADDRESS, VALIDATOR_ACCOUNT } from "./api-stub/addresses";

test.describe("Address", () => {
  test("adds up what the address holds and splits its AKT by where it is", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByRole("heading", { level: 1, name: HOLDER })).toBeVisible();
    await expect(page.getByText("Vesting account")).toBeVisible();
    await expect(panel(page, "Total value")).toContainText("$365.50");
    await expect(panel(page, "Total value")).toContainText("Leaves out the tokens without a known price.");
    await expect(panel(page, "Total value").getByRole("link", { name: "30,074,275" })).toHaveAttribute("href", /\/blocks\/30074275/);

    const split = page.getByRole("table", { name: "AKT by where it is" }).getByRole("row");
    await expect(split).toHaveText([
      "Available50 AKT$17.505.00%",
      "Delegated800 AKT$280.0080.00%",
      "Unbonding90 AKT$31.509.00%",
      "Rewards10 AKT$3.501.00%",
      "Commission0 AKT$0.000.00%",
      "Vesting50 AKT$17.505.00%",
      "Total AKT1,000 AKT$350.00"
    ]);
  });

  test("gives no total while the price of AKT is unknown, rather than one without the AKT", async ({ page }) => {
    await page.route("**/v1/market-data*", route => route.fulfill({ status: 503, json: {} }));
    await page.goto(`/addresses/${HOLDER}`);

    await expect(panel(page, "Total value")).toContainText("Total value—");
    await expect(panel(page, "Tokens").getByRole("listitem")).toHaveText([
      "ATOM via Osmosis2.5 ATOM$10.50",
      "ACT5 ACT$5.00",
      "ibc/0FF00FF0…F00FF01,234",
      "AKT1,000 AKT"
    ]);
  });

  test("lists every token, the most valuable first", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    await expect(panel(page, "Tokens").getByRole("listitem")).toHaveText([
      "AKT1,000 AKT$350.00",
      "ATOM via Osmosis2.5 ATOM$10.50",
      "ACT5 ACT$5.00",
      "ibc/0FF00FF0…F00FF01,234"
    ]);
  });

  test("lists the validators it stakes with, more on request", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    const rows = page.getByRole("table", { name: "Staked with" }).getByRole("row");
    await expect(rows).toHaveCount(11);
    await expect(rows.nth(1)).toContainText("Borealis");
    await expect(rows.nth(1)).toContainText("600 AKT");
    await expect(rows.nth(1)).toContainText("10 AKT");
    await expect(rows.nth(1).getByRole("link", { name: "Borealis" })).toHaveAttribute("href", /\/validators\/akashvaloper1borealis/);

    await page.getByRole("button", { name: "Show more validators" }).click();

    await expect(rows).toHaveCount(12);
    await expect(rows.nth(11)).toContainText("EclipseJailed, earns nothing");
    await expect(page.getByRole("button", { name: "Show more validators" })).toBeHidden();
  });

  test("tells when unbonding stake and vesting tokens become available", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    const unbondings = page.getByRole("list", { name: "Unbonding stake" }).getByRole("listitem");
    await expect(unbondings.nth(0)).toContainText("90 AKTfrom Cirrus");
    await expect(unbondings.nth(0)).toContainText("in 4d 11h");
    await expect(unbondings.nth(1)).toContainText("with the next block");

    await expect(panel(page, "Vesting")).toContainText("100 AKT of 400 AKT still held back.");
    const releases = page.getByRole("list", { name: "Vesting releases" }).getByRole("listitem");
    await expect(releases.nth(0)).toHaveText("Jan 1, 2025300 AKTReleased");
    await expect(releases.nth(1)).toContainText("100 AKTin 99d 23h");
  });

  test("shows what the address spends on Akash and what its provider earned", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    await expect(panel(page, "Deployments")).toContainText("12 so far, 2 open.");
    await expect(panel(page, "Deployments").getByRole("link", { name: "See them all" })).toHaveAttribute(
      "href",
      new RegExp(`/addresses/${HOLDER}/deployments`)
    );
    const spending = page.getByRole("table", { name: "Spending" }).getByRole("row");
    await expect(spending.nth(1)).toContainText("GPU120.5 ACT3");
    await expect(spending.nth(1)).toContainText("43.124907 ACT");
    await expect(spending.nth(2)).toContainText("CPU only7 AKT1,200");

    await expect(panel(page, "Provider")).toContainText("https://provider.holder.example:8443 · no longer registered");
    await expect(page.getByRole("table", { name: "Earnings" }).getByRole("row").nth(1)).toContainText("CPU only9 USDC4");
  });

  test("lists the votes the address cast, more on request", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);

    const votes = page.getByRole("table", { name: "Votes" }).getByRole("row");
    await expect(votes).toHaveCount(6);
    await expect(votes.nth(1)).toContainText("Yes");
    await expect(votes.nth(1).getByRole("link", { name: "Proposal number 60" })).toHaveAttribute("href", /\/proposals\/60/);

    await page.getByRole("button", { name: "Show more votes" }).click();
    await expect(votes).toHaveCount(8);
  });

  test("keeps the account in view while switching between its parts", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);
    await page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Transactions" }).click();

    await expect(page).toHaveURL(new RegExp(`/addresses/${HOLDER}/transactions`));
    await expect(page.getByRole("heading", { level: 1, name: HOLDER })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Transactions" })).toHaveAttribute("aria-current", "page");
  });

  test("shows an address nobody used as empty rather than broken", async ({ page }) => {
    await page.goto(`/addresses/${UNUSED_ADDRESS}`);

    await expect(panel(page, "Holdings")).toHaveText("Nobody has used this address yet, so it holds nothing.");
    await expect(page.getByText("This address has no transactions")).toBeVisible();
    await expect(panel(page, "Deployments")).toBeHidden();
    await expect(panel(page, "Provider")).toBeHidden();
    await expect(panel(page, "Votes")).toBeHidden();
  });

  test("names the validator an account runs", async ({ page }) => {
    await page.goto(`/addresses/${VALIDATOR_ACCOUNT}`);

    await expect(panel(page, "Holdings")).toHaveText("This address holds nothing right now.");
    await expect(page.getByText("Runs the validator").getByRole("link", { name: "Borealis" })).toHaveAttribute("href", /\/validators\/akashvaloper1borealis/);
  });

  test("offers a retry when the holdings cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/addresses/**", route => (isApiDown ? route.fulfill({ status: 502, json: {} }) : route.fallback()));
    await page.goto(`/addresses/${HOLDER}`);

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(panel(page, "Total value")).toBeVisible();
  });

  test("keeps the previous page while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByRole("heading", { name: "Account Detail" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Redelegations" })).toBeVisible();

    await page.goto(`/addresses/${UNUSED_ADDRESS}`);
    await expect(page.getByText("Address not found or not indexed yet.")).toBeVisible();
  });
});

function panel(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}
