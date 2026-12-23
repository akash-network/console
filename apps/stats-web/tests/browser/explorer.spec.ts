import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { LATEST_BLOCK } from "./api-stub/api-responses";
import { PROPOSER } from "./api-stub/chain";
import { OPEN_PROPOSAL } from "./api-stub/proposals";

test.describe("Explorer", () => {
  test("sums up the network on the home page", async ({ page }) => {
    await page.goto("/explorer");

    await expect(page.getByRole("heading", { name: "Explorer", level: 1 })).toBeVisible();
    await expect(statCard(page, "Block height")).toContainText(LATEST_BLOCK.height.toLocaleString("en-US"));
    await expect(statCard(page, "Block time")).toContainText("6.0s");
    await expect(statCard(page, "Staking APR")).toContainText("4.9%");
    await expect(statCard(page, "Bonded")).toContainText("73.44M AKT · 24.4%");
    await expect(statCard(page, "Market cap")).toContainText("$105.39M");
    await expect(page.getByRole("listitem").filter({ hasText: PROPOSER.moniker })).toContainText("14.5%");
  });

  test("shows the latest proposals and how many are in voting", async ({ page }) => {
    await page.goto("/explorer");

    const proposals = page.getByRole("listitem").filter({ hasText: /#\d+/ });

    await expect(proposals).toHaveCount(5);
    await expect(proposals.first()).toContainText(OPEN_PROPOSAL.title!);
    await expect(proposals.first()).toContainText("Voting");
    await expect(page.getByText("1 in voting")).toBeVisible();
  });

  test("reaches every section from the menu", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Explorer" }).click();
    const sections = page.getByRole("navigation", { name: "Explorer" });

    for (const [title, path] of [
      ["Proposals", "/proposals"],
      ["Blocks", "/blocks"],
      ["Transactions", "/transactions"],
      ["Validators", "/validators"],
      ["Overview", "/explorer"]
    ]) {
      await sections.getByRole("link", { name: title }).click();

      await expect(page).toHaveURL(path);
      await expect(sections.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
    }
  });

  test("keeps the sections off the other pages", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Network overview" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Explorer" })).toBeHidden();
  });

  test("offers a retry when the proposals cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/proposals?*", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/explorer");

    const failure = page.getByRole("alert").filter({ hasText: "Couldn't load proposals." });
    await expect(failure).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await failure.getByRole("button", { name: "Try again" }).click();

    await expect(page.getByText(OPEN_PROPOSAL.title!)).toBeVisible();
  });
});

test.describe("Explorer while its flag is off", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
  });

  test("hides the menu entry and the home page", async ({ page }) => {
    await page.goto("/explorer");

    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Explorer" })).toBeHidden();
  });

  test("shows the block list without the explorer sections", async ({ page }) => {
    await page.goto("/blocks");

    await expect(page.getByRole("heading", { name: "Blocks" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Explorer" })).toBeHidden();
  });
});

function statCard(page: Page, label: string) {
  return page.getByRole("region", { name: label });
}
