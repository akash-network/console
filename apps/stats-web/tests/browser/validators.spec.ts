import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { PROPOSER } from "./api-stub/api-responses";

test.describe("Validators", () => {
  test("compares the active validators, most voting power first", async ({ page }) => {
    await page.goto("/validators");

    await expect(validatorNames(page)).toHaveText(["Aurora Validators", "Borealis", "Cirrus", "Drizzle"]);
    await expect(row(page, "Borealis")).toHaveText(/^2Borealis25\.00M25.00%55.00%1.00%\d.\d\d%173 \/ 1732599.75%$/);
    await expect(page.getByRole("region", { name: "Active validators" })).toContainText("4");
    await expect(page.getByRole("region", { name: "Bonded" })).toContainText("100.00M AKT");
    await expect(page.getByRole("region", { name: "Enough to halt the chain" })).toContainText("2");
  });

  test("sorts by a column and turns the order around on a second click", async ({ page }) => {
    await page.goto("/validators");
    const votesCast = page.getByRole("columnheader", { name: "Votes cast" });

    await votesCast.getByRole("button").click();
    await expect(votesCast).toHaveAttribute("aria-sort", "descending");
    await expect(validatorNames(page)).toHaveText(["Borealis", "Cirrus", "Aurora Validators", "Drizzle"]);

    await votesCast.getByRole("button").click();
    await expect(votesCast).toHaveAttribute("aria-sort", "ascending");
    await expect(validatorNames(page)).toHaveText(["Drizzle", "Aurora Validators", "Cirrus", "Borealis"]);
  });

  test("lists the validators outside the active set and marks the jailed ones", async ({ page }) => {
    await page.goto("/validators");
    await page.getByRole("group", { name: "Validator status" }).getByRole("button", { name: "Inactive" }).click();

    await expect(validatorNames(page)).toHaveText(["Eclipse"]);
    await expect(row(page, "Eclipse")).toContainText("Jailed");
  });

  test("says so when there is no inactive validator", async ({ page }) => {
    await page.route("**/explorer/v1/validators", route => route.fulfill({ json: { data: [] } }));
    await page.goto("/validators");
    await page.getByRole("group", { name: "Validator status" }).getByRole("button", { name: "Inactive" }).click();

    await expect(page.getByText("There are no inactive validators.")).toBeVisible();
  });

  test("finds a validator by name and opens its page", async ({ page }) => {
    await page.goto("/validators");
    const search = page.getByRole("searchbox", { name: "Search validators" });

    await search.fill("nobody");
    await expect(page.getByText("No validator matches this search.")).toBeVisible();

    await search.fill("CIRR");
    await expect(validatorNames(page)).toHaveText(["Cirrus"]);
    await expect(row(page, "Cirrus").getByRole("link")).toHaveAttribute("href", /\/validators\/akashvaloper1cirrus\?/);
  });

  test("offers a retry when the validators cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/validators", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/validators");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(row(page, "Borealis")).toBeVisible();
  });

  test("keeps the previous list while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));
    await page.goto("/validators");

    await expect(page.getByRole("row", { name: new RegExp(PROPOSER.moniker) })).toContainText("14.5");
    await expect(page.getByRole("searchbox", { name: "Search validators" })).toBeHidden();
  });
});

function row(page: Page, moniker: string) {
  return page.getByRole("table", { name: "Validators" }).getByRole("row").filter({ hasText: moniker });
}

function validatorNames(page: Page) {
  return page.getByRole("table", { name: "Validators" }).getByRole("link");
}
