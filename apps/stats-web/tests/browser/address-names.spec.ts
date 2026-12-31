import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { HOLDER, UNUSED_ADDRESS, VALIDATOR_ACCOUNT } from "./api-stub/addresses";

import type { AddressName } from "@/services/explorer-api/explorer-api.service";

const SOURCE = "https://example.com/wallets";

test.describe("Address names", () => {
  test("names an address on its own page and links to where the name comes from", async ({ page }) => {
    await nameAddresses(page, [{ address: HOLDER, name: "Example Exchange", kind: "exchange", source: SOURCE }]);
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByText("Example Exchange")).toBeVisible();
    await expect(page.getByRole("link", { name: "Source of this name" })).toHaveAttribute("href", SOURCE);
  });

  test("names an account of the chain without a source", async ({ page }) => {
    await nameAddresses(page, [{ address: HOLDER, name: "Deployment escrow", kind: "module", source: null }]);
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByText("Deployment escrow")).toBeVisible();
    await expect(page.getByRole("link", { name: "Source of this name" })).toBeHidden();
  });

  test("names a validator's account once, by the link to the validator", async ({ page }) => {
    await nameAddresses(page, [{ address: VALIDATOR_ACCOUNT, name: "Borealis", kind: "validator", source: null }]);
    await page.goto(`/addresses/${VALIDATOR_ACCOUNT}`);

    await expect(page.getByText("Runs the validator")).toBeVisible();
    await expect(page.getByText("Borealis", { exact: true })).toHaveCount(1);
  });

  test("names the other account of a transfer", async ({ page }) => {
    await nameAddresses(page, [{ address: UNUSED_ADDRESS, name: "Example Exchange", kind: "exchange", source: SOURCE }]);
    await page.goto(`/addresses/${HOLDER}/activity`);

    const counterparty = page.getByRole("table", { name: "Activity" }).getByRole("link", { name: "Example Exchange" });
    await expect(counterparty).toHaveAttribute("href", new RegExp(`/addresses/${UNUSED_ADDRESS}`));
    await expect(counterparty).toHaveAttribute("title", UNUSED_ADDRESS);
  });

  test("marks the name of a validator, which picks its own", async ({ page }) => {
    await nameAddresses(page, [{ address: UNUSED_ADDRESS, name: "Example Exchange", kind: "validator", source: null }]);
    await page.goto(`/addresses/${HOLDER}/activity`);

    await expect(page.getByRole("table", { name: "Activity" }).getByRole("link", { name: "Example Exchange (validator)" })).toBeVisible();
  });
});

async function nameAddresses(page: Page, names: AddressName[]) {
  await page.route("**/explorer/v1/address-names", route => route.fulfill({ json: { data: names } }));
}
