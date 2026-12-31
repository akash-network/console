import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { PASSED_PROPOSAL, VOTING_PROPOSAL } from "./api-stub/proposals";

import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

const LIVE_TALLY = VOTING_PROPOSAL.liveTally!;

test.describe("Live tally", () => {
  test("shows where the vote stands, how long is left and what the quorum still needs", async ({ page }) => {
    await openVotingProposal(page);

    await expect(resultOf(page)).toContainText("Result so far");
    await expect(resultOf(page).getByRole("group", { name: "Turnout" })).toContainText("20.00%Quorum not reached");
    await expect(resultOf(page).getByRole("note")).toContainText("Voting ends in 4d 5h.");
    await expect(resultOf(page).getByRole("note")).toContainText("13 AKT more has to vote to reach the quorum.");
    await expect(page.getByRole("region", { name: "Details" })).toContainText("Voting endsDec 27, 2026, 00:00 UTC");
  });

  test("follows the tally without a reload and stops at the final result", async ({ page }) => {
    let answer: ProposalDetail = VOTING_PROPOSAL;
    let requestCount = 0;
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}`, route => {
      requestCount++;
      return route.fulfill({ json: { data: answer } });
    });
    await openVotingProposal(page);
    await expect(resultOf(page).getByRole("group", { name: "Turnout" })).toContainText("20.00%");

    answer = { ...VOTING_PROPOSAL, liveTally: { ...LIVE_TALLY, yes: "45000000" } };
    await page.clock.runFor(16_000);
    await expect(resultOf(page).getByRole("group", { name: "Turnout" })).toContainText("50.00%Quorum reached");

    answer = { ...VOTING_PROPOSAL, status: "passed", liveTally: null, finalTally: PASSED_PROPOSAL.finalTally };
    await page.clock.runFor(16_000);
    await expect(resultOf(page)).not.toContainText("so far");
    await expect(resultOf(page).getByRole("note")).toBeHidden();

    const finalRequestCount = requestCount;
    await page.clock.runFor(60_000);
    expect(requestCount).toBe(finalRequestCount);
  });

  test("does not call a vote ended while its end time is not known yet", async ({ page }) => {
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}`, route => route.fulfill({ json: { data: { ...VOTING_PROPOSAL, votingEndTime: null } } }));
    await openVotingProposal(page);

    await expect(resultOf(page).getByRole("note")).toContainText("Voting is open. 13 AKT more has to vote to reach the quorum.");
  });

  test("keeps the last tally between the end of the vote and its final result", async ({ page }) => {
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}`, route =>
      route.fulfill({ json: { data: { ...VOTING_PROPOSAL, status: "rejected", votingEndTime: "2026-12-22T18:29:00.000Z" } } })
    );
    await openVotingProposal(page);

    await expect(resultOf(page).getByRole("group", { name: "Turnout" })).toContainText("20.00%");
    await expect(resultOf(page).getByRole("note")).toContainText("Voting has ended. The final result is on its way.");
  });

  test("lists new deposits without a reload while the deposit is open", async ({ page }) => {
    let depositCount = 1;
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}`, route =>
      route.fulfill({ json: { data: { ...VOTING_PROPOSAL, status: "deposit_period", liveTally: null } } })
    );
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}/deposits?*`, route => {
      const deposits = Array.from({ length: depositCount }, (_, index) => ({
        depositor: `akash1depositor${index}`,
        height: index,
        datetime: null,
        amount: []
      }));
      return route.fulfill({ json: { data: { deposits, nextCursor: null } } });
    });
    await openVotingProposal(page);
    const depositors = page.getByRole("region", { name: "Deposits" }).getByRole("listitem");
    await expect(depositors).toHaveCount(1);

    depositCount = 2;
    await page.clock.runFor(16_000);

    await expect(depositors).toHaveCount(2);
  });

  test("keeps the last tally and its age while updates fail", async ({ page }) => {
    let isApiDown = false;
    await page.route(`**/explorer/v1/proposals/${VOTING_PROPOSAL.id}`, route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await openVotingProposal(page);
    await expect(resultOf(page).getByRole("note")).toContainText("Updated 30m ago");

    isApiDown = true;
    await page.clock.runFor(5 * 60_000);

    await expect(resultOf(page).getByRole("group", { name: "Turnout" })).toContainText("20.00%");
    await expect(resultOf(page).getByRole("note")).toContainText("Updated 35m ago");
  });

  test("tells which validators have not voted yet", async ({ page }) => {
    await page.goto(`/proposals/${VOTING_PROPOSAL.id}/votes`);
    await page.getByRole("button", { name: "Not yet" }).click();

    await expect(page.getByRole("table", { name: "Votes" }).getByRole("cell", { name: "Borealis" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Votes" }).getByRole("cell", { name: "Aurora Validators" })).toBeHidden();
  });
});

async function openVotingProposal(page: Page) {
  await page.clock.install({ time: new Date("2026-12-22T18:30:00Z") });
  await page.goto(`/proposals/${VOTING_PROPOSAL.id}`);
}

function resultOf(page: Page) {
  return page.getByRole("region", { name: "Result" });
}
