import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { DROPPED_PROPOSAL, OPEN_PROPOSAL, PASSED_PROPOSAL } from "./api-stub/proposals";

test.describe("Proposal", () => {
  test("opens from the list and leads back to it", async ({ page }) => {
    await page.goto("/proposals");
    await page.getByRole("link", { name: PASSED_PROPOSAL.title!, exact: true }).click();

    await expect(page).toHaveURL(`/proposals/${PASSED_PROPOSAL.id}`);
    await expect(page).toHaveTitle(new RegExp(`Proposal #${PASSED_PROPOSAL.id}`));
    await expect(page.getByRole("heading", { name: PASSED_PROPOSAL.title!, level: 1 })).toBeVisible();
    await expect(page.getByText("Software upgrade · Expedited")).toBeVisible();

    await page.getByRole("link", { name: "All proposals" }).click();
    await expect(page).toHaveURL("/proposals");
  });

  test("shows the result with its turnout, threshold and veto", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}`);
    const result = page.getByRole("region", { name: "Result" });

    await expect(result).toContainText("202 accounts voted");
    await expect(result).toContainText("75.00%45.00M AKT");
    await expect(result).toContainText("16.67%10.00M AKT");
    await expect(result.getByRole("group", { name: "Turnout" })).toContainText("60.00%Quorum reached · 33.4% quorum");
    await expect(result.getByRole("group", { name: "Yes, without abstain" })).toContainText("90.00%Enough yes votes · 66.7% needed");
    await expect(result.getByRole("group", { name: "No with veto" })).toContainText("3.33%Not vetoed · 33.4% limit");
  });

  test("shows who proposed and paid for it, when, and what it changes", async ({ page }) => {
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}`);

    const details = page.getByRole("region", { name: "Details" });
    await expect(details.getByRole("link", { name: "akash1gp957c…gkqfnw" })).toHaveAttribute("href", new RegExp(`^/addresses/${PASSED_PROPOSAL.proposer}`));
    await expect(details).toContainText("SubmittedNov 29, 2026, 00:00 UTC");
    await expect(details).toContainText("Voting endedDec 6, 2026, 00:00 UTC");
    await expect(details).toContainText("2,000 AKT");
    await expect(page.getByRole("region", { name: "Deposits" }).getByRole("listitem")).toHaveText([/1,000 AKT/, /1,000 AKT/]);

    const changes = page.getByRole("region", { name: "Requested changes" });
    await expect(changes).toContainText("Versionv2.4.1");
    await expect(changes).toContainText("At block29,997,935");
    await changes.getByText("Raw message").click();
    await expect(changes.getByText('"@type": "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade"')).toBeVisible();
  });

  test("formats the description without running or loading anything its author put in it", async ({ page }) => {
    const requestsToAuthor: string[] = [];
    page.on("request", request => {
      if (request.url().includes("tracker.example")) requestsToAuthor.push(request.url());
    });
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}`);
    const description = page.getByRole("region", { name: "Description" });

    await expect(description.getByRole("heading", { name: "Why upgrade" })).toBeVisible();
    await expect(description.getByRole("cell", { name: "200,000" })).toBeVisible();
    await expect(description.getByRole("cell", { name: "Old style table" })).toBeVisible();
    await expect(description.getByRole("link", { name: "Discussion" })).toHaveAttribute("rel", "noopener noreferrer nofollow");
    await expect(description.getByRole("link", { name: "Image: Chart" })).toHaveAttribute("href", "https://tracker.example/chart.png");
    await expect(description.getByText("free tokens")).not.toHaveAttribute("href", /javascript/);
    await expect(description.locator("img, iframe, video, script")).toHaveCount(0);
    await expect(page).toHaveTitle(/Proposal #/);
    expect(requestsToAuthor).toEqual([]);
  });

  test("says why there is no result while voting is open or when it never went to a vote", async ({ page }) => {
    await page.goto(`/proposals/${OPEN_PROPOSAL.id}`);
    await expect(resultOf(page)).toContainText("12 accounts voted");
    await expect(resultOf(page)).toContainText("Voting is open.");
    await expect(page.getByRole("region", { name: "Details" })).toContainText("Voting endsDec 27, 2026, 00:00 UTC");

    await page.goto(`/proposals/${DROPPED_PROPOSAL.id}`);
    await expect(resultOf(page)).toContainText("never went to a vote");
  });

  test("says what is not known about an old proposal and why the chain could not execute it", async ({ page }) => {
    await page.goto("/proposals/1");

    await expect(resultOf(page)).toContainText("Turnout is not known");
    await expect(resultOf(page)).toContainText("The chain could not execute it: insufficient community pool");
    await expect(page.getByRole("region", { name: "Details" })).toContainText("ProposerNot recorded");
    await expect(page.getByRole("region", { name: "Details" })).toContainText("Before the chain's first block");
  });

  test("is found by its number in the search", async ({ page }) => {
    await page.goto("/explorer");
    const search = page.getByRole("textbox", { name: /Search by/ }).first();
    await search.fill(`#${OPEN_PROPOSAL.id}`);
    await search.press("Enter");

    await expect(page).toHaveURL(`/proposals/${OPEN_PROPOSAL.id}`);
  });

  test("tells a proposal that does not exist from an address that makes no sense", async ({ page }) => {
    await page.goto("/proposals/999");
    await expect(page.getByText("There is no proposal #999.")).toBeVisible();

    await page.goto("/proposals/abc");
    await expect(page.getByText("Page not found.")).toBeVisible();
  });

  test("offers a retry when the proposal cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route(`**/explorer/v1/proposals/${PASSED_PROPOSAL.id}`, route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto(`/proposals/${PASSED_PROPOSAL.id}`);
    const retry = page.getByRole("button", { name: "Try again" });

    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(page.getByRole("heading", { name: PASSED_PROPOSAL.title!, level: 1 })).toBeVisible();
  });
});

function resultOf(page: Page) {
  return page.getByRole("region", { name: "Result" });
}
