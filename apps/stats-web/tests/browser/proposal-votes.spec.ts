import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { PASSED_PROPOSAL } from "./api-stub/proposals";
import { VOTE_TX_HASH } from "./api-stub/votes";

test.describe("Proposal votes", () => {
  test("shows each validator's vote, power and time, including the ones that did not vote", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}`);
    await page.getByRole("navigation", { name: "Proposal" }).getByRole("link", { name: "Votes" }).click();

    await expect(page).toHaveURL(`/proposals/${PASSED_PROPOSAL.id}/votes`);
    await expect(page).toHaveTitle(/Votes on proposal #/);
    await expect(voteRows(page)).toHaveCount(3);
    await expect(voteRows(page).nth(0)).toContainText("Aurora Validators10.66M AKTYesDec 5, 2026, 16:09 UTC");
    await expect(voteRows(page).nth(1)).toContainText("Borealis8.21M AKTDid not vote");
    await expect(voteRows(page).nth(2)).toContainText("No with veto");
  });

  test("filters the validators by vote", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}/votes`);

    await filterButton(page, "Did not vote").click();
    await expect(voteRows(page)).toHaveText([/Borealis/]);
    await filterButton(page, "No with veto").click();
    await expect(voteRows(page)).toHaveText([/Cirrus/]);
    await filterButton(page, "Abstain").click();
    await expect(page.getByText("No vote matches this filter.")).toBeVisible();
  });

  test("lists the votes of all accounts page by page, with the weights of a split vote", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}/votes`);
    await page.getByRole("button", { name: "All accounts" }).click();

    await expect(voteRows(page)).toHaveCount(50);
    await expect(voteRows(page).first()).toContainText("Yes 70% · Abstain 30%");
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(voteRows(page)).toHaveCount(70);
    await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  });

  test("filters the votes of all accounts and leads to the transaction of one", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}/votes`);
    await page.getByRole("button", { name: "All accounts" }).click();
    await expect(filterButton(page, "Did not vote")).toBeHidden();
    await filterButton(page, "No").click();

    await expect(voteRows(page)).toHaveCount(1);
    await expect(voteRows(page).getByRole("link", { name: "80C51C…9D91" })).toHaveAttribute("href", new RegExp(`^/transactions/${VOTE_TX_HASH}`));
  });

  test("offers a retry when the votes cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/validator-votes", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}/votes`);
    const retry = page.getByRole("button", { name: "Try again" });

    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(voteRows(page)).toHaveCount(3);
  });
});

function voteRows(page: Page) {
  return page
    .getByRole("table", { name: "Votes" })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
}

function filterButton(page: Page, name: string) {
  return page.getByRole("group", { name: "Vote", exact: true }).getByRole("button", { name, exact: true });
}
