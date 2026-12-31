import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { EXCHANGE } from "./api-stub/accounts";

test.describe("Network", () => {
  test("opens from the explorer menu and shows what the network runs and how to reach it", async ({ page }) => {
    await page.goto("/explorer");
    await page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Network" }).click();
    const software = page.getByRole("region", { name: "Chain and software" });

    await expect(page).toHaveURL(/\/network$/);
    await expect(page.getByRole("region", { name: "Supply", exact: true })).toContainText("300.00M AKT");
    await expect(page.getByRole("region", { name: "Staked", exact: true })).toContainText("25.00%");
    await expect(page.getByRole("region", { name: "Inflation", exact: true })).toContainText("4.00%");
    await expect(page.getByRole("region", { name: "Community pool", exact: true })).toContainText("5.20M AKT");
    await expect(software).toContainText("Chain idakashnet-2");
    await expect(software).toContainText("Akash2.4.1");
    await expect(software).toContainText("Cosmos SDK0.53.9-akash.0");
    await expect(software).toContainText("CometBFT0.38.26");
    await expect(page.getByRole("list", { name: "Public RPC endpoints" }).getByRole("listitem").first()).toContainText("https://");
    await expect(page.getByRole("list", { name: "Public API endpoints" }).getByRole("listitem").first()).toContainText("https://");
  });

  test("shows the settings in units people read, under the chain's own names", async ({ page }) => {
    await page.goto("/network");

    await expect(group(page, "Staking")).toContainText("Time to unstakeunbonding_time21 days");
    await expect(group(page, "Staking")).toContainText("Lowest commissionmin_commission_rate5%");
    await expect(group(page, "Staking")).toContainText("Token to stakebond_denomAKT");
    await expect(group(page, "Governance")).toContainText("Deposit to start the votemin_deposit1,000 AKT");
    await expect(group(page, "Governance")).toContainText("Deposit burned when too few voteburn_vote_quorumNo");
    await expect(group(page, "Blocks")).toContainText("Most gas in a blockblock.max_gasNo limit");
    await expect(group(page, "Prices").getByRole("link", { name: "Example Exchange" })).toHaveAttribute("href", new RegExp(`/addresses/${EXCHANGE}`));
    await expect(page.getByText("As of block 30,074,277, Dec 22, 2026, 18:16 UTC.")).toBeVisible();
  });

  test("shows a setting it has no words for yet", async ({ page }) => {
    await page.goto("/network");

    await expect(group(page, "Prices")).toContainText("Next settingnext_setting10 minutes");
  });

  test("says so when the settings have not been read yet", async ({ page }) => {
    await page.route("**/explorer/v1/network-info", route => route.fulfill({ status: 404, json: {} }));
    await page.goto("/network");

    await expect(page.getByText("The network's settings have not been read yet.")).toBeVisible();
  });

  test("offers a retry when the settings cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/network-info", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/network");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(group(page, "Staking")).toBeVisible();
  });

  test("does not exist while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
    await page.goto("/network");

    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  });
});

function group(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}
