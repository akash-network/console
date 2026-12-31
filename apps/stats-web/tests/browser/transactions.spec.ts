import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { LATEST_HEIGHT, TRANSACTION_HASH } from "./api-stub/chain";
import { LISTED_TRANSACTIONS, SEARCH_BOUNDARY } from "./api-stub/transactions";

const PAGE_SIZE = 25;

test.describe("Transactions", () => {
  test("lists what each transaction did, cost and whether it worked", async ({ page }) => {
    await page.goto("/transactions");

    await expect(rows(page)).toHaveCount(PAGE_SIZE);
    const [send, failed] = [rows(page).first(), rows(page).nth(3)];
    await expect(send).toContainText("Send");
    await expect(send).toContainText("Success");
    await expect(send).toContainText("2.5 AKT");
    await expect(send).toContainText("0.004654 AKT");
    await expect(send.getByRole("link", { name: "30,074,277" })).toHaveAttribute("href", new RegExp(`/blocks/${LATEST_HEIGHT}`));
    await expect(send.getByRole("link").first()).toHaveAttribute("href", new RegExp(`/transactions/${TRANSACTION_HASH}`));
    await expect(failed.getByTitle("out of gas")).toHaveText("Failed");
  });

  test("pages back through older transactions", async ({ page }) => {
    await page.goto("/transactions");
    await page.getByRole("link", { name: "Older" }).click();

    await expect(page).toHaveURL(`/transactions?before=${LATEST_HEIGHT - PAGE_SIZE + 1}-0`);
    await expect(rows(page).first()).toContainText((LATEST_HEIGHT - PAGE_SIZE).toLocaleString("en-US"));

    await page.getByRole("link", { name: "Older" }).click();
    await expect(rows(page)).toHaveCount(LISTED_TRANSACTIONS.length - 2 * PAGE_SIZE);
    await expect(page.getByRole("link", { name: "Older" })).toBeHidden();

    await page.getByRole("link", { name: "Latest" }).click();
    await expect(rows(page).first()).toContainText(LATEST_HEIGHT.toLocaleString("en-US"));
  });

  test("filters by type and result and keeps both in the link", async ({ page }) => {
    await page.goto("/transactions");
    const filters = page.getByRole("search", { name: "Filter transactions" });

    await expect(filters.getByRole("combobox").locator("option")).toHaveText(["All types", "Create bid", "Send", "Vote"]);
    await filters.getByRole("combobox").selectOption({ label: "Create bid" });
    await expect(rows(page)).toHaveCount(20);
    await filters.getByRole("button", { name: "Failed" }).click();
    await expect(rows(page)).toHaveCount(5);
    await expect(rows(page).filter({ hasText: "Create bid" }).filter({ hasText: "Failed" })).toHaveCount(5);
    await expect(page).toHaveURL("/transactions?type=MsgCreateBid&result=failed");

    await page.reload();
    await expect(rows(page)).toHaveCount(5);
    await expect(filters.getByRole("combobox")).toHaveValue("MsgCreateBid");
    await expect(filters.getByRole("button", { name: "Failed" })).toHaveAttribute("aria-pressed", "true");
  });

  test("filters by day from a link and from the date fields", async ({ page }) => {
    await page.goto("/transactions?to=2026-12-21");
    await expect(page.getByText("No transaction matches.")).toBeVisible();
    await expect(page.getByLabel("To day")).toHaveValue("2026-12-21");

    await page.getByLabel("To day").fill("2026-12-22");

    await expect(page).toHaveURL("/transactions?to=2026-12-22");
    await expect(rows(page)).toHaveCount(PAGE_SIZE);
  });

  test("waits for a whole year before it filters by a day", async ({ page }) => {
    await page.goto("/transactions");
    await expect(rows(page)).toHaveCount(PAGE_SIZE);

    await page.getByLabel("From day").fill("0002-12-22");

    await expect(page.getByLabel("From day")).toHaveValue("0002-12-22");
    await expect(page).toHaveURL("/transactions");

    await page.getByLabel("From day").blur();
    await expect(page.getByLabel("From day")).toHaveValue("");
  });

  test("offers to look further back when a part of the chain has no match", async ({ page }) => {
    await page.goto("/transactions?type=MsgVote&result=failed");
    await expect(page.getByText("Nothing matches in this part of the chain.", { exact: false })).toBeVisible();

    await page.getByRole("link", { name: "Older" }).click();

    await expect(page).toHaveURL(new RegExp(`before=${SEARCH_BOUNDARY}`));
    await expect(rows(page)).toHaveCount(1);
  });

  test("shows new transactions as they arrive until the reader turns that off", async ({ page }) => {
    let newest = 1;
    await page.clock.install();
    await page.route("**/explorer/v1/transactions?*", route =>
      route.fulfill({ json: { data: LISTED_TRANSACTIONS.slice(newest, newest + PAGE_SIZE), nextCursor: null } })
    );
    await page.goto("/transactions");
    await expect(rows(page).first()).toContainText((LATEST_HEIGHT - 1).toLocaleString("en-US"));
    await page.getByRole("button", { name: "Follow new transactions", pressed: true }).click();

    newest = 0;
    await page.clock.runFor(20_000);
    await expect(rows(page).first()).toContainText((LATEST_HEIGHT - 1).toLocaleString("en-US"));

    await page.getByRole("button", { name: "Follow new transactions", pressed: false }).click();
    await page.clock.runFor(7_000);
    await expect(rows(page).first()).toContainText(LATEST_HEIGHT.toLocaleString("en-US"));
  });

  test("offers a retry when the transactions cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/transactions?*", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/transactions");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(rows(page)).toHaveCount(PAGE_SIZE);
  });
});

test.describe("Transaction trends", () => {
  test("follows the transactions, failures and fees per day", async ({ page }) => {
    await page.goto("/transactions");
    await page.getByRole("navigation", { name: "Transactions" }).getByRole("link", { name: "Trends" }).click();
    const panel = page.getByRole("region", { name: "Transactions per day" });

    await expect(page).toHaveURL("/transactions/trends");
    await expect(panel.getByRole("img", { name: "Latest value 49,000" })).toBeVisible();
    await panel.getByRole("button", { name: "Failed" }).click();
    await expect(panel.getByRole("img", { name: "Latest value 5.00%" })).toBeVisible();
    await panel.getByRole("button", { name: "Fees" }).click();
    await expect(panel.getByRole("img", { name: "Latest value 490 AKT" })).toBeVisible();
    await panel.getByRole("button", { name: "Average fee" }).click();
    await expect(panel.getByRole("img", { name: "Latest value 0.01 AKT" })).toBeVisible();
    await expect(panel).toContainText("The history starts on Mar 8, 2021.");
  });

  test("ranks the types used most and opens their transactions", async ({ page }) => {
    await page.goto("/transactions/trends");
    const types = page.getByRole("table", { name: "Most used types" }).getByRole("row");

    await expect(types.nth(1)).toContainText("Create bid");
    await expect(types.nth(1)).toContainText("600");
    await expect(types.nth(1)).toContainText("10.00%");
    await expect(types.nth(2)).toContainText("Send");
    await expect(types).toHaveCount(4);

    await types.nth(1).getByRole("link", { name: "Create bid" }).click();
    await expect(page).toHaveURL("/transactions?type=MsgCreateBid");
    await expect(rows(page)).toHaveCount(20);
  });

  test("does not exist while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
    await page.goto("/transactions/trends");

    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  });
});

function rows(page: Page) {
  return page
    .getByRole("table", { name: "Transactions" })
    .getByRole("row")
    .filter({ has: page.getByRole("cell") });
}
