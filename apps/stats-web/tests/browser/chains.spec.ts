import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { ACCOUNT, EXPIRED_CHANNEL, LATE_CHANNEL, RELAYER } from "./api-stub/chain-routes";

test.describe("Chains", () => {
  test("opens from the explorer menu and lists the open routes, the busiest first", async ({ page }) => {
    await page.goto("/explorer");
    await page.getByRole("navigation", { name: "Explorer" }).getByRole("link", { name: "Chains" }).click();

    await expect(page).toHaveURL(/\/chains$/);
    await expect(page.getByRole("region", { name: "Transfers to Akash" })).toContainText("1,507");
    await expect(page.getByRole("region", { name: "Transfers from Akash" })).toContainText("1,202");
    await expect(page.getByRole("region", { name: "Value to Akash" })).toContainText("$354.0K");
    await expect(page.getByText("The value leaves out 2 transfers of tokens without a known price.")).toBeVisible();
    await expect(rows(page, "Routes")).toHaveText([
      /^Chain/,
      /^Osmosischannel-9Working1,504\$354\.0K1,200\$315\.0K0.+ago$/,
      /^Kavachannel-37Working3\$0\.0000.+ago$/,
      /^Osmosischannel-26Nothing arrives02\$0\.001.+ago$/,
      /^Cronoschannel-40Idle000Never$/
    ]);
  });

  test("counts transfers over the period picked", async ({ page }) => {
    await page.goto("/chains");
    const osmosis = rows(page, "Routes").nth(1);
    await expect(osmosis).toContainText("1,504");

    await page.getByRole("button", { name: "7 days" }).click();
    await expect(osmosis).toContainText(/150\$12\.0K70\$4,000\.00/);
    await expect(page.getByText("in the last 7 days")).toBeVisible();

    await page.getByRole("button", { name: "24 hours" }).click();
    await expect(osmosis).toContainText(/20\$2,500\.5010\$900\.00/);
    await expect(page.getByText("Nobody carried a transfer in this period.")).toBeVisible();
  });

  test("lists the routes that do not work apart, and finds one among them", async ({ page }) => {
    await page.goto("/chains");
    await page.getByRole("button", { name: "Not working 31" }).click();

    await expect(rows(page, "Routes")).toHaveCount(26);
    await expect(rows(page, "Routes").nth(1)).toHaveText(/^arkhchannel-72Never opened000Never$/);
    await page.getByRole("button", { name: "Show more routes" }).click();
    await expect(rows(page, "Routes")).toHaveCount(32);

    const search = page.getByRole("searchbox", { name: "Search chains" });
    await search.fill("lost-7");
    await expect(rows(page, "Routes").nth(1)).toHaveText(/^lost-7channel-84Not working/);
    await search.fill("no such chain");
    await expect(page.getByText("No route matches.")).toBeVisible();
  });

  test("lists the transfers with how each ended", async ({ page }) => {
    await page.goto("/chains");
    await expect(rows(page, "Transfers")).toHaveCount(26);
    await expect(rows(page, "Transfers").nth(1)).toHaveText(/^Osmosis → Akash1 AKTosmo1abroadabroadakash1qxqxqx…qxqxqxArrived.+agoABABAB…ABAB$/);
    await page.getByRole("button", { name: "Show more transfers" }).click();

    await expect(rows(page, "Transfers")).toHaveCount(35);
    await expect(rows(page, "Transfers").filter({ hasText: "Kava → Akash" })).toContainText("2.5 ATOM");
    await expect(page.getByRole("button", { name: "Show more transfers" })).toBeHidden();
  });

  test("shows which transfers are late", async ({ page }) => {
    await page.goto("/chains");
    await page.getByRole("combobox", { name: "Outcome" }).selectOption("On their way");

    await expect(rows(page, "Transfers")).toHaveCount(2);
    await expect(rows(page, "Transfers").nth(1)).toHaveText(/^Akash → Osmosis1 AKT.+Late/);

    await page.getByRole("search", { name: "Filter transfers" }).getByRole("button", { name: "To Akash" }).click();
    await expect(page.getByText("No transfer matches.")).toBeVisible();
  });

  test("takes only the side on Akash for an account", async ({ page }) => {
    await page.goto("/chains/37");
    const transfer = rows(page, "Transfers").nth(1);

    await expect(transfer.getByRole("cell").nth(2)).toHaveAttribute("title", ACCOUNT);
    await expect(transfer.getByRole("cell").nth(2).getByRole("link")).toHaveCount(0);
    await expect(transfer.getByRole("cell").nth(3).getByRole("link")).toHaveAttribute("href", new RegExp(`/addresses/${ACCOUNT}`));

    await page.goto("/chains/9");
    await page.getByRole("combobox", { name: "Outcome" }).selectOption("Refused");
    await expect(rows(page, "Transfers").nth(1).getByRole("cell").nth(3)).toHaveText("not an address");
    await expect(rows(page, "Transfers").nth(1).getByRole("cell").nth(3).getByRole("link")).toHaveCount(0);
  });

  test("shows the traffic per day, averaged over the days of a point", async ({ page }) => {
    await page.goto("/chains");
    const history = page.getByRole("region", { name: "Transfers per day" });

    await expect(history).toContainText("60");
    await history.getByRole("button", { name: "To Akash" }).click();
    await expect(history).toContainText("40");
    await history.getByRole("button", { name: "From Akash" }).click();
    await expect(history).toContainText("20");
    await history.getByRole("button", { name: "Failed" }).click();
    await expect(history).toContainText("2");
    await expect(history).toContainText("The history starts on Mar 8, 2021.");
  });

  test("names the relayers and the chains they serve", async ({ page }) => {
    await page.goto("/chains");

    await expect(rows(page, "Relayers")).toHaveText([/^Account/, /^akash1relaye…layer0Osmosis, Kava907765.+ago$/, /^akash1qxqxqx…qxqxqxKava30.+ago$/]);
    await rows(page, "Relayers").nth(1).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/addresses/${RELAYER}`));
  });

  test("says nothing about a period it is still reading, though the one before was empty", async ({ page }) => {
    await page.goto("/chains");
    await page.getByRole("button", { name: "24 hours" }).click();
    const relayers = page.getByRole("region", { name: "Relayers" });
    await expect(relayers).toContainText("Nobody carried a transfer in this period.");

    const release = await holdBack(page, "**/explorer/v1/ibc-relayers?*");
    await page.getByRole("button", { name: "7 days" }).click();
    await expect(relayers.getByLabel("Loading the relayers")).toBeVisible();
    await expect(relayers).not.toContainText("Nobody carried a transfer");

    release();
    await expect(rows(page, "Relayers")).toHaveCount(3);
  });

  test("tells that a chart has no history only for the range it has read", async ({ page }) => {
    await page.route("**/explorer/v1/ibc-transfer-days?*", route => route.fulfill({ json: { data: { startsOn: null, points: [] } } }));
    await page.goto("/chains");
    const history = page.getByRole("region", { name: "Transfers per day" });
    await expect(history).toContainText("There is no history to show for this period yet.");

    await page.unroute("**/explorer/v1/ibc-transfer-days?*");
    const release = await holdBack(page, "**/explorer/v1/ibc-transfer-days?*");
    await history.getByRole("button", { name: "7D" }).click();
    await expect(history.getByLabel("Loading the transfers per day")).toBeVisible();
    await expect(history).not.toContainText("There is no history");

    release();
    await expect(history).toContainText("The history starts on Mar 8, 2021.");
  });

  test("opens a route with its own traffic, transfers and relayers", async ({ page }) => {
    await page.goto("/chains");
    await rows(page, "Routes").nth(3).getByRole("link").click();
    const details = page.getByRole("region", { name: "Details" });

    await expect(page).toHaveURL(new RegExp(`/chains/${LATE_CHANNEL}`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Osmosischannel-26");
    await expect(page.getByRole("region", { name: "Transfers from Akash" })).toContainText("2");
    await expect(details).toContainText("Tokens were sent over this route in the last 30 days, but none have arrived.");
    await expect(details).toContainText("Transfers on their way1");
    await expect(details).toContainText("Light client on Akash07-tendermint-18");
    await expect(rows(page, "Transfers")).toHaveCount(3);
    await expect(rows(page, "Relayers")).toHaveCount(2);
    await expect(page.getByRole("region", { name: "Transfers per day" })).toContainText("30");
    await page.getByRole("link", { name: "Connected chains" }).click();
    await expect(page).toHaveURL(/\/chains$/);
  });

  test("warns about a chain that calls itself by a known id and tells why its route does not work", async ({ page }) => {
    await page.goto(`/chains/channel-${EXPIRED_CHANNEL}`);
    const details = page.getByRole("region", { name: "Details" });

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("osmosis-1channel-77");
    await expect(details).toContainText("Not working");
    await expect(details).toContainText("so nothing can move over it");
    await expect(details).toContainText("The other chain calls itself osmosis-1, which nobody confirmed.");
  });

  test("says so for a route there is not", async ({ page }) => {
    await page.goto("/chains/999");
    await expect(page.getByText("There is no such route on Akash.")).toBeVisible();

    await page.goto("/chains/osmosis");
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  });

  test("says so when the chains have not been read yet", async ({ page }) => {
    await page.route("**/explorer/v1/ibc-channels", route => route.fulfill({ status: 404, json: {} }));

    for (const path of ["/chains", "/chains/9"]) {
      await page.goto(path);
      await expect(page.getByText("The connected chains have not been read yet.")).toBeVisible();
    }
  });

  test("offers a retry when the chains cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route("**/explorer/v1/ibc-channels", route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto("/chains");

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(rows(page, "Routes").nth(1)).toContainText("Osmosis");
  });

  test("does not exist while the explorer flag is off", async ({ page }) => {
    await page.route("**/unleash?*", route => route.fulfill({ json: { toggles: [] } }));

    for (const path of ["/chains", "/chains/9"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    }
  });
});

function rows(page: Page, table: string) {
  return page.getByRole("table", { name: table }).getByRole("row");
}

async function holdBack(page: Page, url: string) {
  let release: () => void = () => undefined;
  const released = new Promise<void>(resolve => (release = resolve));
  await page.route(url, async route => {
    await released;
    await route.fallback();
  });
  return release;
}
