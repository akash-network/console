import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { HOLDER, UNUSED_ADDRESS } from "./api-stub/addresses";

test.describe("Address activity", () => {
  test("draws the balance of a token over time, up to the balance now", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);
    await page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Activity" }).click();

    await expect(page).toHaveURL(new RegExp(`/addresses/${HOLDER}/activity`));
    const balance = page.getByRole("region", { name: "Balance over time" });
    await expect(balance.getByRole("img", { name: "Latest value 50 AKT" })).toBeVisible();

    await balance.getByRole("combobox", { name: "Token of the graph" }).selectOption("ACT");
    await expect(balance.getByRole("img", { name: "Latest value 5 ACT" })).toBeVisible();
  });

  test("lists what moved the balance, each row leading to its transaction or block", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}/activity`);

    await expect(rows(page)).toHaveCount(26);
    await expect(rows(page).nth(1)).toContainText("Transfer");
    await expect(rows(page).nth(1)).toContainText("+2.5 AKT");
    await expect(rows(page).nth(1).getByRole("link", { name: "akash1unused…unused" })).toHaveAttribute("href", new RegExp(`/addresses/${UNUSED_ADDRESS}`));
    await expect(rows(page).nth(1).getByRole("link", { name: "6D6620…0C83" })).toHaveAttribute("href", /\/transactions\/6D662050/);
    await expect(rows(page).nth(3).getByRole("link", { name: "30,074,250" })).toHaveAttribute("href", /\/blocks\/30074250/);

    await page.getByRole("button", { name: "Show more activity" }).click();

    await expect(rows(page)).toHaveCount(35);
    await expect(rows(page).last()).toContainText("Balance at genesis");
    await expect(page.getByRole("button", { name: "Show more activity" })).toBeHidden();
  });

  test("filters by direction, type, token and date", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}/activity`);
    const filters = page.getByRole("search", { name: "Filter activity" });

    await filters.getByRole("button", { name: "Out" }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(1)).toContainText("Transaction fee");

    await filters.getByRole("button", { name: "All" }).click();
    await filters.getByRole("combobox", { name: "Token" }).selectOption("ACT");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(1)).toContainText("+5 ACT");

    await filters.getByRole("combobox", { name: "Token" }).selectOption("All tokens");
    await filters.getByLabel("From day").fill("2026-12-22");
    await filters.getByLabel("To day").fill("2026-12-22");
    await expect(rows(page)).toHaveCount(4);
  });

  test("says when a match may still be further back", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}/activity`);
    await page.getByRole("combobox", { name: "Type of activity" }).selectOption("Balance at genesis");

    await expect(page.getByText("Nothing matches in the latest activity. Show more to look further back.")).toBeVisible();
    await page.getByRole("button", { name: "Show more activity" }).click();
    await expect(rows(page).nth(1)).toContainText("Balance at genesis");
  });

  test("downloads the rows the filters leave", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}/activity`);
    await page.getByRole("button", { name: "Out" }).click();
    await expect(rows(page)).toHaveCount(2);

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);

    expect(download.suggestedFilename()).toBe(`${HOLDER}-activity.csv`);
    expect((await readFile(await download.path(), "utf8")).split("\n")).toEqual([
      "Time (UTC),Block,Transaction,Type,Amount,Token,Balance after,Other account",
      "2026-12-22T18:00:00.000Z,30074260,6D662050DFFACDCD333BD2F9EC55FD420C06575AB55BAA1527AE42690DB90C83,Transaction fee,-0.005,AKT,47.5,",
      ""
    ]);
    await expect(page.getByRole("status").filter({ hasText: "The file holds every row that matches: 1." })).toBeVisible();
  });

  test("shows an unused address without a graph or activity", async ({ page }) => {
    await page.goto(`/addresses/${UNUSED_ADDRESS}/activity`);

    await expect(page.getByText("This address never held this token.")).toBeVisible();
    await expect(page.getByText("No activity matches.")).toBeVisible();
  });

  test("offers a retry when the activity cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/balance-history?*", route => (isApiDown ? route.fulfill({ status: 502, json: {} }) : route.fallback()));
    await page.goto(`/addresses/${HOLDER}/activity`);

    await page.getByRole("button", { name: "Download CSV" }).click();
    await expect(page.getByText("The download failed. Please try again.")).toBeVisible();

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();
    await expect(rows(page)).toHaveCount(26);
  });
});

function rows(page: Page) {
  return page.getByRole("table", { name: "Activity" }).getByRole("row");
}
