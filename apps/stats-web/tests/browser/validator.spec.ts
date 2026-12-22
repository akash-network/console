import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const ACTIVE_VALIDATOR = "/validators/akashvaloper1borealis";
const JAILED_VALIDATOR = "/validators/akashvaloper1eclipse";

test.describe("Validator", () => {
  test("sets its figures beside the averages of the active set", async ({ page }) => {
    await page.goto("/validators");
    await page.getByRole("table", { name: "Validators" }).getByRole("link", { name: "Borealis" }).click();

    await expect(page.getByRole("heading", { name: "Borealis", level: 1 })).toBeVisible();
    await expect(panel(page, "Voting power")).toContainText("25.00M AKT25.00% · #2 of 4");
    await expect(panel(page, "Commission")).toContainText("1.00%Average 9.00%");
    await expect(panel(page, "Votes cast")).toContainText("173 of 173Average 40.46%");
    await expect(panel(page, "Uptime")).toContainText("99.75%Average 96.93%");
  });

  test("shows which of the latest blocks it signed, missed and proposed", async ({ page }) => {
    await page.goto(ACTIVE_VALIDATOR);

    const blocks = panel(page, "Signed blocks").getByRole("list", { name: "Latest blocks" }).getByRole("link");
    await expect(blocks).toHaveCount(4);
    await expect(blocks.nth(0)).toHaveAccessibleName("Block 30,074,277: signed, proposed");
    await expect(blocks.nth(1)).toHaveAccessibleName("Block 30,074,276: missed");
    await expect(blocks.nth(2)).toHaveAccessibleName("Block 30,074,275: signed for no block");
    await expect(panel(page, "Signed blocks")).toContainText("25 missed of the last 10,000");
  });

  test("lists the blocks it proposed, more on request", async ({ page }) => {
    await page.goto(ACTIVE_VALIDATOR);

    const rows = page.getByRole("table", { name: "Proposed blocks" }).getByRole("row");
    await expect(rows).toHaveCount(11);
    await expect(rows.nth(1).getByRole("link", { name: "30,074,277" })).toHaveAttribute("href", /\/blocks\/30074277/);

    await page.getByRole("button", { name: "Show more" }).click();

    await expect(rows).toHaveCount(13);
    await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  });

  test("tells what it is, what it owes and where to find it", async ({ page }) => {
    await page.goto(ACTIVE_VALIDATOR);

    await expect(panel(page, "About")).toContainText("Runs from the north");
    await expect(panel(page, "About").getByRole("link", { name: "borealis.example" })).toHaveAttribute("href", "http://borealis.example");
    await expect(panel(page, "Stake and rewards")).toContainText("Delegators3,085");
    await expect(panel(page, "Stake and rewards")).toContainText("Own stake6 AKT");
    await expect(panel(page, "Stake and rewards")).toContainText("Unclaimed rewards1.5 AKT");
    await expect(panel(page, "Stake and rewards")).toContainText("Of which commissionNone");
    await expect(panel(page, "Addresses").getByRole("link", { name: "akash1borealis" })).toHaveAttribute("href", /\/addresses\/akash1borealis/);
  });

  test("lists what it did with every proposal it could vote on", async ({ page }) => {
    await page.goto(ACTIVE_VALIDATOR);
    await page.getByRole("navigation", { name: "Validator" }).getByRole("link", { name: "Votes" }).click();

    await expect(page).toHaveURL(/\/validators\/akashvaloper1borealis\/votes/);
    await expect(panel(page, "Votes")).toContainText("Voted on 2 of the 3 proposals decided since it was created on Jan 3, 2022.");
    await expect(voteRows(page)).toHaveText([
      /^60Fund the community call series.*Not yet/,
      /^59.*Yes/,
      /^57Mainnet upgrade 57.*Did not vote/,
      /^56.*No with veto/
    ]);
    await expect(voteRows(page).nth(2).getByRole("link")).toHaveAttribute("href", "/proposals/57");

    await panel(page, "Votes").getByRole("button", { name: "Did not vote" }).click();
    await expect(voteRows(page)).toHaveCount(2);
    await panel(page, "Votes").getByRole("button", { name: "Abstain" }).click();
    await expect(page.getByText("No vote matches this filter.")).toBeVisible();
  });

  test("shows a long voting record in parts, from the start again after a change of filter", async ({ page }) => {
    const proposals = Array.from({ length: 60 }, (_, index) => ({
      id: 60 - index,
      title: `Proposal ${60 - index}`,
      kind: "text",
      status: "passed",
      votingEndTime: "2026-12-17T12:42:32.693Z",
      vote: null
    }));
    await page.route("**/validators/akashvaloper1borealis/proposal-votes", route =>
      route.fulfill({ json: { data: { createdTime: null, possible: 60, cast: 0, proposals } } })
    );
    await page.goto(`${ACTIVE_VALIDATOR}/votes`);
    const showMore = panel(page, "Votes").getByRole("button", { name: "Show more" });

    await expect(page).toHaveTitle(/^Votes of validator akashvaloper1borealis/);
    await expect(voteRows(page)).toHaveCount(25);
    await showMore.click();
    await expect(voteRows(page)).toHaveCount(50);
    await showMore.click();
    await expect(voteRows(page)).toHaveCount(60);
    await expect(showMore).toBeHidden();

    await panel(page, "Votes").getByRole("button", { name: "Did not vote" }).click();
    await expect(voteRows(page)).toHaveCount(25);
  });

  test("draws its voting power and share over a chosen period and says since when it is known", async ({ page }) => {
    const requestedDays: Array<string | null> = [];
    page.on("request", request => {
      if (request.url().includes("/power-history")) requestedDays.push(new URL(request.url()).searchParams.get("days"));
    });
    await page.goto(`${ACTIVE_VALIDATOR}/stake`);
    const history = panel(page, "Voting power over time");

    await expect(history.getByRole("img", { name: "Latest value 25.00M AKT" })).toBeVisible();
    await expect(history).toContainText("The history starts on Mar 8, 2021.");
    await history.getByRole("button", { name: "Share" }).click();
    await expect(history.getByRole("img", { name: "Latest value 25.00%" })).toBeVisible();

    await history.getByRole("button", { name: "ALL" }).click();
    await expect.poll(() => requestedDays).toEqual(["365", "10000"]);
  });

  test("adds up the stake that came and left over a period", async ({ page }) => {
    await page.goto(ACTIVE_VALIDATOR);
    await page.getByRole("navigation", { name: "Validator" }).getByRole("link", { name: "Stake" }).click();
    const flow = panel(page, "Stake flow");

    await expect(page).toHaveURL(/\/validators\/akashvaloper1borealis\/stake/);
    await expect(flow).toContainText("Net change-70.0K AKT");
    await expect(flow).toContainText("Undelegation cancelled2 AKT");
    await expect(flow.getByRole("list").getByRole("listitem")).toHaveText(["Cirrus-70.0K AKT"]);

    await flow.getByRole("button", { name: "24 hours" }).click();
    await expect(flow).toContainText("Net change+10.5 AKT");
    await expect(flow).toContainText("No stake moved between this validator and another one.");
  });

  test("lists the stake changes, of one kind or all, more on request", async ({ page }) => {
    await page.goto(`${ACTIVE_VALIDATOR}/stake`);
    const changes = panel(page, "Stake changes");
    const rows = tableRows(page, "Stake changes");

    await expect(rows).toHaveCount(10);
    await expect(rows.nth(0)).toContainText("Undelegation cancelled");
    await expect(rows.nth(1)).toContainText("-5 AKT");
    await expect(rows.nth(2)).toContainText("Redelegated to Cirrus");
    await changes.getByRole("button", { name: "Show more stake changes" }).click();
    await expect(rows).toHaveCount(13);

    await changes.getByRole("button", { name: "Redelegated" }).click();
    await expect(rows).toHaveText([/^Redelegated to Cirrus.*-70\.0K AKT/, /^Redelegated from Cirrus.*\+0\.25 AKT/]);
    await expect(rows.nth(0).getByRole("link", { name: "Cirrus" })).toHaveAttribute("href", /\/validators\/akashvaloper1cirrus/);
  });

  test("lists the largest delegators and marks the validator's own stake", async ({ page }) => {
    await page.goto(`${ACTIVE_VALIDATOR}/stake`);
    const rows = tableRows(page, "Delegators");

    await expect(rows).toHaveCount(10);
    await expect(rows.nth(0)).toContainText("12.00M AKT12.00%");
    await expect(rows.nth(1)).toContainText("the validator itself");
    await page.getByRole("button", { name: "Show more delegators" }).click();
    await expect(rows).toHaveCount(12);
  });

  test("says so when there is no such validator", async ({ page }) => {
    await page.goto("/validators/akashvaloper1nobody/votes");

    await expect(page.getByText("There is no validator with this address.")).toBeVisible();
  });

  test("says since when a validator is jailed", async ({ page }) => {
    await page.goto(JAILED_VALIDATOR);

    await expect(page.getByText("Jailed since Dec 3, 2026")).toBeVisible();
    await expect(panel(page, "Voting power")).toContainText("Not in the active set");
    await expect(panel(page, "Signed blocks")).toContainText("Not in the active set for the latest 2 blocks.");
    await expect(page.getByText("This validator has not proposed a block.")).toBeVisible();
  });

  test("offers a retry when the validator cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/validators/akashvaloper1borealis", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto(ACTIVE_VALIDATOR);

    const failure = page.getByRole("alert").filter({ hasText: "Couldn't load this validator." });
    await expect(failure).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await failure.getByRole("button", { name: "Try again" }).click();

    await expect(page.getByRole("heading", { name: "Borealis", level: 1 })).toBeVisible();
  });

  test("keeps the previous page while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
    await page.goto(ACTIVE_VALIDATOR);

    await expect(page.getByRole("heading", { name: "Validator Details" })).toBeVisible();
    await expect(page.getByText("The previous page")).toBeVisible();
  });
});

function voteRows(page: Page) {
  return tableRows(page, "Votes");
}

function tableRows(page: Page, name: string) {
  return page
    .getByRole("table", { name })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
}

function panel(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}
