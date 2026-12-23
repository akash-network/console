import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { listBlocksFrom } from "./api-stub/blocks";
import { LATEST_HEIGHT } from "./api-stub/chain";

const PAGE_SIZE = 25;

test.describe("Blocks", () => {
  test("sums up the last 24 hours", async ({ page }) => {
    await page.goto("/blocks");

    await expect(page.getByRole("region", { name: "Latest block" })).toContainText(formatHeight(LATEST_HEIGHT));
    await expect(page.getByRole("region", { name: "Blocks, 24h" })).toContainText("14,678");
    await expect(page.getByRole("region", { name: "Transactions, 24h" })).toContainText("59,262");
    await expect(page.getByRole("region", { name: "Avg block time, 24h" })).toContainText("5.89s");
  });

  test("pages back through older blocks and forward again", async ({ page }) => {
    await page.goto("/blocks");
    await expect(blockLink(page, LATEST_HEIGHT)).toBeVisible();

    await page.getByRole("link", { name: "Older" }).click();
    await expect(page).toHaveURL(`/blocks?before=${LATEST_HEIGHT - PAGE_SIZE + 1}`);
    await expect(blockLink(page, LATEST_HEIGHT - PAGE_SIZE)).toBeVisible();
    await expect(blockLink(page, LATEST_HEIGHT)).toBeHidden();

    await page.getByRole("link", { name: "Older" }).click();
    await expect(blockLink(page, LATEST_HEIGHT - 2 * PAGE_SIZE)).toBeVisible();

    await page.getByRole("link", { name: "Newer" }).click();
    await expect(blockLink(page, LATEST_HEIGHT - PAGE_SIZE)).toBeVisible();

    await page.getByRole("link", { name: "Newer" }).click();
    await expect(page).toHaveURL("/blocks");
    await expect(blockLink(page, LATEST_HEIGHT)).toBeVisible();
  });

  test("ends at the first block", async ({ page }) => {
    await page.goto("/blocks?before=20");

    await expect(blockLink(page, 1)).toBeVisible();
    await expect(blockLink(page, 19)).toBeVisible();
    await expect(page.getByRole("link", { name: "Older" })).toBeHidden();
  });

  test("shows new blocks as they arrive until the reader turns that off", async ({ page }) => {
    let newestHeight = LATEST_HEIGHT;
    await page.clock.install();
    await page.route("**/explorer/v1/blocks?*", route => route.fulfill({ json: { data: listBlocksFrom(newestHeight, PAGE_SIZE) } }));
    await page.goto("/blocks");
    await expect(blockLink(page, LATEST_HEIGHT)).toBeVisible();

    newestHeight = LATEST_HEIGHT + 1;
    await page.clock.runFor(7_000);
    await expect(blockLink(page, LATEST_HEIGHT + 1)).toBeVisible();

    await page.getByRole("button", { name: "Follow new blocks", pressed: true }).click();
    newestHeight = LATEST_HEIGHT + 2;
    await page.clock.runFor(20_000);
    await expect(blockLink(page, LATEST_HEIGHT + 2)).toBeHidden();

    await page.getByRole("button", { name: "Follow new blocks", pressed: false }).click();
    await page.clock.runFor(7_000);
    await expect(blockLink(page, LATEST_HEIGHT + 2)).toBeVisible();
  });

  test("opens the block at a height", async ({ page }) => {
    await page.goto("/blocks");
    const form = page.getByRole("form", { name: "Go to a block" });

    await form.getByRole("textbox").fill("latest");
    await form.getByRole("button", { name: "Go" }).click();
    await expect(form.getByRole("alert")).toContainText("Enter a block height");

    await form.getByRole("textbox").fill(formatHeight(LATEST_HEIGHT));
    await form.getByRole("button", { name: "Go" }).click();
    await expect(page.getByRole("heading", { name: `Block ${formatHeight(LATEST_HEIGHT)}` })).toBeVisible();
  });

  test("offers a retry when the blocks cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/blocks?*", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/blocks");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(blockLink(page, LATEST_HEIGHT)).toBeVisible();
  });

  test("offers a retry when an older page cannot be loaded", async ({ page }) => {
    let isApiDown = false;
    await page.route("**/explorer/v1/blocks?before=*", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/blocks");
    await expect(blockLink(page, LATEST_HEIGHT)).toBeVisible();

    isApiDown = true;
    await page.getByRole("link", { name: "Older" }).click();
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    await expect(blockLink(page, LATEST_HEIGHT)).toBeHidden();
    isApiDown = false;
    await retry.click();

    await expect(blockLink(page, LATEST_HEIGHT - PAGE_SIZE)).toBeVisible();
  });

  test("offers no newer page while the newest block is unknown", async ({ page }) => {
    await page.route("**/explorer/v1/block-stats", route => route.fulfill({ status: 503, json: {} }));
    await page.goto("/blocks?before=100");

    await expect(blockLink(page, 99)).toBeVisible();
    await expect(page.getByRole("link", { name: "Latest" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Newer" })).toBeHidden();
  });
});

function blockLink(page: Page, height: number) {
  return page.getByRole("table", { name: "Blocks" }).getByRole("link", { name: formatHeight(height), exact: true });
}

function formatHeight(height: number) {
  return height.toLocaleString("en-US");
}
