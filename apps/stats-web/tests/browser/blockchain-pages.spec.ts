import { expect, test } from "@playwright/test";

import { BLOCKS, LATEST_BLOCK, RECIPIENT_ADDRESS, TRANSACTION } from "./api-stub/api-responses";
import { PROPOSER } from "./api-stub/chain";

test.describe("Blockchain pages", () => {
  test("shows the latest block and transaction on the dashboard", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Network overview" })).toBeVisible();
    await expect(page.getByRole("link", { name: LATEST_BLOCK.height.toLocaleString("en-US") }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "6D6620…0C83" })).toBeVisible();
  });
});

test.describe("Block and transaction pages while the explorer is off", () => {
  test.beforeEach(async ({ context }) => {
    await context.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
  });

  test("opens a block from the block list and a transaction from the block", async ({ page, context }) => {
    await page.goto("/blocks");

    await expect(page.getByRole("link", { name: PROPOSER.moniker })).toHaveCount(BLOCKS.length);
    await page.getByRole("link", { name: LATEST_BLOCK.height.toLocaleString("en-US") }).click();

    await expect(page.getByRole("heading", { name: `Details for Block #${LATEST_BLOCK.height}` })).toBeVisible();
    await expect(page.getByText(LATEST_BLOCK.hash)).toBeVisible();
    const [transactionPage] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "6D6620...B90C83" }).click()]);

    await expect(transactionPage).toHaveURL(new RegExp(`/transactions/${TRANSACTION.hash}`));
    await expect(transactionPage.getByText(TRANSACTION.hash)).toBeVisible();
    await expect(transactionPage.getByRole("link", { name: RECIPIENT_ADDRESS })).toBeVisible();
  });

  test("says when a block does not exist", async ({ page }) => {
    await page.goto("/blocks/99999999");

    await expect(page.getByText("Block not found or not indexed yet.", { exact: false })).toBeVisible();
  });

  test("offers a retry when the blocks cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/v1/blocks?limit=20", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/blocks");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(page.getByRole("link", { name: LATEST_BLOCK.height.toLocaleString("en-US") })).toBeVisible();
  });
});

test.describe("Search", () => {
  test("opens the block at the searched height", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("banner").getByRole("search").getByRole("textbox").fill(String(LATEST_BLOCK.height));
    await page.keyboard.press("Enter");

    await expect(page.getByRole("heading", { name: `Block ${LATEST_BLOCK.height.toLocaleString("en-US")}` })).toBeVisible();
  });

  test("says when nothing matches the search", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("banner").getByRole("search").getByRole("textbox").fill("not an address");
    await page.keyboard.press("Enter");

    await expect(page.getByRole("banner").getByRole("alert")).toContainText("No block height, transaction hash or Akash address matches this search.");
  });
});
