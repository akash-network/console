import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { EMPTY_BLOCK_HEIGHT, hashOf, LATEST_EXPLORER_BLOCK, RECORDED_SIGNATURES } from "./api-stub/blocks";
import { LATEST_HEIGHT, PROPOSER, TRANSACTION_HASH } from "./api-stub/chain";

test.describe("Block", () => {
  test("describes the block and its transactions", async ({ page }) => {
    await page.goto(`/blocks/${LATEST_HEIGHT}`);

    const details = page.getByRole("region", { name: "Details" });
    await expect(details).toContainText("Dec 22, 2026, 18:16 UTC");
    await expect(details).toContainText(hashOf(LATEST_HEIGHT));
    await expect(details).toContainText("2 (1 failed)");
    await expect(details).toContainText("200,000 of 246,156 asked for");
    await expect(details).toContainText("0.006154 AKT");
    await expect(details.getByRole("link", { name: PROPOSER.moniker })).toHaveAttribute("href", new RegExp(`/validators/${PROPOSER.operatorAddress}`));

    const rows = page.getByRole("table", { name: "Transactions" }).getByRole("row");
    await expect(rows.nth(1)).toContainText("Send +1");
    await expect(rows.nth(1)).toContainText("Success");
    await expect(rows.nth(1).getByRole("link")).toHaveAttribute("href", new RegExp(`/transactions/${TRANSACTION_HASH}`));
    await expect(rows.nth(2)).toContainText("Create bid");
    await expect(rows.nth(2).getByTitle("out of gas")).toHaveText("Failed");
  });

  test("shows the transactions of a busy block in steps", async ({ page }) => {
    const transactions = Array.from({ length: 60 }, (_, index) => ({ ...LATEST_EXPLORER_BLOCK.transactions[0], index, hash: hashOf(index) }));
    await page.route(`**/explorer/v1/blocks/${LATEST_HEIGHT}`, route => route.fulfill({ json: { data: { ...LATEST_EXPLORER_BLOCK, transactions } } }));
    await page.goto(`/blocks/${LATEST_HEIGHT}`);

    const links = page.getByRole("table", { name: "Transactions" }).getByRole("link");
    await expect(links).toHaveCount(50);
    await page.getByRole("button", { name: "Show more" }).click();

    await expect(links).toHaveCount(60);
    await expect(page.getByRole("button", { name: "Show more" })).toBeHidden();
  });

  test("lists who signed, missed or signed for no block", async ({ page }) => {
    await page.goto(`/blocks/${EMPTY_BLOCK_HEIGHT}`);

    const signatures = page.getByRole("region", { name: "Signatures" });
    await expect(signatures).toContainText("3 of 7 validators signed this block.");
    await expect(signatures.getByRole("list", { name: "Signed", exact: true }).getByRole("listitem")).toHaveCount(3);
    await expect(signatures.getByRole("list", { name: "Signed for no block" }).getByRole("listitem")).toHaveText(/Drizzle/);
    const missed = signatures.getByRole("list", { name: "Missed" });
    await expect(missed.getByRole("link", { name: "Eclipse" })).toHaveAttribute("href", /\/validators\/akashvaloper1eclipse/);
    await expect(missed).toContainText("9A8B7C…11BB");
    await expect(missed).toContainText("1 not identified");
    await expect(page.getByText("This block has no transactions.")).toBeVisible();
  });

  test("shows the newest block's signatures once they arrive", async ({ page }) => {
    let haveArrived = false;
    await page.clock.install();
    await page.route(`**/explorer/v1/blocks/${LATEST_HEIGHT}/signatures`, route =>
      haveArrived ? route.fulfill({ json: { data: RECORDED_SIGNATURES } }) : route.fallback()
    );
    await page.goto(`/blocks/${LATEST_HEIGHT}`);
    await expect(page.getByText("Its signatures arrive with the next one", { exact: false })).toBeVisible();

    haveArrived = true;
    await page.clock.runFor(7_000);

    await expect(page.getByText("3 of 7 validators signed this block.")).toBeVisible();
  });

  test("says when a block is too old to show who signed it", async ({ page }) => {
    await page.goto("/blocks/1");

    await expect(page.getByText("This block is too old to show who signed it.", { exact: false })).toBeVisible();
    await expect(nearbyLink(page, "Previous")).toBeHidden();
    await expect(nearbyLink(page, "Next")).toBeVisible();
  });

  test("steps to the previous and the next block", async ({ page }) => {
    await page.goto(`/blocks/${LATEST_HEIGHT}`);
    await expect(nearbyLink(page, "Next")).toBeHidden();

    await nearbyLink(page, "Previous").click();
    await expect(page.getByRole("heading", { name: `Block ${EMPTY_BLOCK_HEIGHT.toLocaleString("en-US")}` })).toBeVisible();

    await nearbyLink(page, "Next").click();
    await expect(page.getByRole("heading", { name: `Block ${LATEST_HEIGHT.toLocaleString("en-US")}` })).toBeVisible();
  });

  test("says when the chain has not reached a block yet", async ({ page }) => {
    await page.goto("/blocks/99999999");

    await expect(page.getByText("The chain has not reached this block yet. The latest is 30,074,277.")).toBeVisible();
  });

  test("does not exist for something that is not a height", async ({ page }) => {
    for (const height of ["1.5", "0", "latest"]) {
      await page.goto(`/blocks/${height}`);
      await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    }
  });

  test("says when a past block is not indexed", async ({ page }) => {
    await page.goto("/blocks/2");

    await expect(page.getByText("This block is not indexed.")).toBeVisible();
  });
});

function nearbyLink(page: Page, name: string) {
  return page.getByRole("navigation", { name: "Nearby blocks" }).getByRole("link", { name });
}
