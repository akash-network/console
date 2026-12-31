import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { HOLDER } from "./api-stub/addresses";
import { ATOM_DENOM, RETURNED_AKT_DENOM, UNNAMED_DENOM } from "./api-stub/tokens";

test.describe("Tokens", () => {
  test("opens from the explorer menu and lists the named tokens by what they are worth", async ({ page }) => {
    await page.goto("/explorer");
    await page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Tokens" }).click();

    await expect(page).toHaveURL(/\/tokens$/);
    await expect(page.getByRole("region", { name: "Tokens on Akash" })).toContainText("5");
    await expect(page.getByRole("region", { name: "With a known name" })).toContainText("4");
    await expect(page.getByRole("region", { name: "Value from other chains" })).toContainText("$21.0K");
    await expect(rows(page, "Tokens")).toHaveText([
      /^Token/,
      /^AKTAkash Network\$0\.35300\.00M\$105\.00M1,130,042$/,
      /^ACTAkash Compute Token\$1\.00289\.3K\$289\.3K843$/,
      /^ATOM via OsmosisCosmos Hub Atom\$4\.205,000\$21\.0K160$/,
      /^AKT via OsmosisAkash Network\$0\.352\$0\.700$/
    ]);
    await expect(page.getByText("1 more tokens came to Akash and have all left again.")).toBeVisible();
  });

  test("lists tokens nobody names by the way they came, without a value", async ({ page }) => {
    await page.goto("/tokens");
    await page.getByRole("button", { name: "Unnamed 1" }).click();

    await expect(rows(page, "Tokens").nth(1)).toHaveText(/^ibc\/0FF00FF0…F00FF0transfer\/channel-115\/uterp—1\.23M—3$/);
  });

  test("searches by the chain a token came through", async ({ page }) => {
    await page.goto("/tokens");
    const search = page.getByRole("searchbox", { name: "Search tokens" });

    await search.fill("sifchain");
    await expect(rows(page, "Tokens")).toHaveCount(2);
    await search.fill("no such chain");
    await expect(page.getByText("No token matches this search.")).toBeVisible();
  });

  test("tells where a token is from and who holds most of it", async ({ page }) => {
    await page.goto("/tokens");
    await rows(page, "Tokens").nth(3).getByRole("link", { name: "ATOM" }).click();
    const details = page.getByRole("region", { name: "Details" });

    await expect(page).toHaveURL(new RegExp(`/tokens/${ATOM_DENOM}`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("ATOMCosmos Hub Atom, via Osmosis");
    await expect(details).toContainText("Cosmos Hub → Osmosis → Akash");
    await expect(details).toContainText("5,000 ATOM (via Osmosis)");
    await expect(details).toContainText("1 ATOM (via Osmosis)");
    await expect(details).toContainText("transfer/channel-9/transfer/channel-0/uatom");
    await expect(page.getByRole("region", { name: "Value of the supply" })).toContainText("$21,000.00");
    await expect(rows(page, "Largest holders").nth(1)).toHaveText("1akash1atom00…00000160012.00%");
    await expect(rows(page, "Largest holders")).toHaveCount(26);

    await page.getByRole("button", { name: "Show more holders" }).click();
    await page.getByRole("button", { name: "Show more holders" }).click();

    await expect(rows(page, "Largest holders")).toHaveCount(61);
    await expect(page.getByText("The largest 60 of 160 holders.")).toBeVisible();
  });

  test("tells AKT that came back another way from AKT itself", async ({ page }) => {
    await page.goto(`/tokens/${RETURNED_AKT_DENOM}`);

    await expect(page.getByText("This is AKT that left Akash and came back another way.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Details" })).toContainText("Akash → Sifchain → Osmosis → Akash");
    await expect(page.getByText("No account holds this token.")).toBeVisible();
  });

  test("warns about a token nobody names", async ({ page }) => {
    await page.goto(`/tokens/${UNNAMED_DENOM}`);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("ibc/0FF00FF0…F00FF0");
    await expect(page.getByText("so there is no telling what it is")).toBeVisible();
  });

  test("sends to the accounts for the holders of AKT", async ({ page }) => {
    await page.goto("/tokens/uakt");

    await expect(page.getByRole("region", { name: "Details" })).toContainText("Made on Akash");
    await page.getByRole("region", { name: "Largest holders" }).getByRole("link", { name: "their own page" }).click();
    await expect(page).toHaveURL(/\/accounts$/);
  });

  test("says so for a token there is not", async ({ page }) => {
    await page.goto("/tokens/factory/akash1abc/nothing");

    await expect(page.getByText("There is no such token on Akash.")).toBeVisible();
  });

  test("finds a token by its denom in the search", async ({ page }) => {
    await page.goto("/explorer");
    const search = page.getByRole("textbox", { name: /^Search by block height/ }).first();
    await search.fill(ATOM_DENOM.toLowerCase());
    await search.press("Enter");

    await expect(page).toHaveURL(new RegExp(`/tokens/${ATOM_DENOM}`));
  });

  test("names the tokens of an address and links to them", async ({ page }) => {
    await page.goto(`/addresses/${HOLDER}`);
    const tokens = page.getByRole("region", { name: "Tokens" });

    await expect(tokens.getByRole("listitem").filter({ hasText: "ATOM" })).toHaveText("ATOM via Osmosis2.5 ATOM$10.50");
    await tokens.getByRole("link", { name: "ATOM" }).click();
    await expect(page).toHaveURL(new RegExp(`/tokens/${ATOM_DENOM}`));
  });

  test("shows denoms instead of names while the tokens cannot be loaded", async ({ page }) => {
    await page.route("**/explorer/v1/tokens", route => route.fulfill({ status: 503, json: {} }));
    await page.goto(`/addresses/${HOLDER}`);

    await expect(page.getByRole("region", { name: "Tokens" }).getByRole("listitem").filter({ hasText: "ibc/A70A" })).toHaveText("ibc/A70AA70A…0AA70A2,500,000");
  });

  test("says so when the tokens have not been counted yet", async ({ page }) => {
    await page.route("**/explorer/v1/tokens", route => route.fulfill({ status: 404, json: {} }));

    for (const path of ["/tokens", "/tokens/uakt"]) {
      await page.goto(path);
      await expect(page.getByText("The tokens have not been counted yet.")).toBeVisible();
    }
  });

  test("offers a retry when the tokens cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/tokens", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/tokens");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(rows(page, "Tokens").nth(1)).toContainText("AKT");
  });

  test("does not exist while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));

    for (const path of ["/tokens", "/tokens/uakt"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    }
  });
});

function rows(page: Page, table: string) {
  return page.getByRole("table", { name: table }).getByRole("row");
}
