import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { DROPPED_PROPOSAL, OPEN_PROPOSAL, PROPOSALS, UNTITLED_PROPOSAL } from "./api-stub/proposals";

const PAGE_SIZE = 25;

test.describe("Proposals", () => {
  test("lists the newest proposals with their type, status and end of voting", async ({ page }) => {
    await page.goto("/proposals");

    await expect(proposalRows(page)).toHaveCount(PAGE_SIZE);
    await expect(proposalRows(page).first()).toContainText(OPEN_PROPOSAL.title!);
    await expect(proposalRows(page).first()).toContainText("Community spend");
    await expect(proposalRows(page).first()).toContainText("Voting");
    await expect(proposalRows(page).first()).toContainText("Ends Dec 27, 2026");
    await expect(proposalRows(page).nth(1)).toContainText(`Proposal #${UNTITLED_PROPOSAL.id}`);
  });

  test("filters by status and shows how many proposals have each", async ({ page }) => {
    await page.goto("/proposals");
    const statuses = page.getByRole("navigation", { name: "Proposal status" });

    await expect(statuses.getByRole("link", { name: "All 60" })).toBeVisible();
    await expect(statuses.getByRole("link", { name: "Passed 58" })).toBeVisible();
    await statuses.getByRole("link", { name: "Deposit not met 1" }).click();

    await expect(page).toHaveURL("/proposals?status=deposit_not_met");
    await expect(proposalRows(page)).toHaveCount(1);
    await expect(proposalRows(page)).toContainText(DROPPED_PROPOSAL.title!);
  });

  test("keeps the status when filtering by type, and both after a reload", async ({ page }) => {
    await page.goto("/proposals?status=passed");
    await page.getByRole("combobox", { name: "Proposal type" }).selectOption("Text");

    await expect(page).toHaveURL("/proposals?status=passed&kind=text");
    await page.reload();

    await expect(page.getByRole("combobox", { name: "Proposal type" })).toHaveValue("text");
    await expect(proposalRows(page)).toHaveCount(1);
    await expect(proposalRows(page)).toContainText(`Proposal #${UNTITLED_PROPOSAL.id}`);
  });

  test("pages back to the first proposal and returns to the newest", async ({ page }) => {
    await page.goto("/proposals");
    const older = page.getByRole("link", { name: "Older" });

    await older.click();
    await expect(page).toHaveURL("/proposals?before=36");
    await expect(proposalRows(page).first()).toContainText("Mainnet upgrade 35");
    await older.click();
    await expect(proposalRows(page)).toHaveCount(PROPOSALS.length - 2 * PAGE_SIZE);
    await expect(proposalRows(page).last()).toContainText("Mainnet upgrade 1");
    await expect(older).toBeHidden();

    await page.getByRole("link", { name: "Newest" }).click();
    await expect(proposalRows(page).first()).toContainText(OPEN_PROPOSAL.title!);
  });

  test("says when no proposal matches the filters", async ({ page }) => {
    await page.goto("/proposals?status=rejected");

    await expect(page.getByText("No proposal matches these filters.")).toBeVisible();
  });

  test("is reached from the explorer home page", async ({ page }) => {
    await page.goto("/explorer");
    await page.getByRole("link", { name: "All proposals" }).click();

    await expect(page).toHaveURL("/proposals");
    await expect(page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Proposals" })).toHaveAttribute("aria-current", "page");
  });
});

function proposalRows(page: Page) {
  return page
    .getByRole("table", { name: "Proposals" })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
}
