import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { FAILED_TRANSACTION_HASH } from "./api-stub/blocks";
import { LATEST_HEIGHT, TRANSACTION_HASH } from "./api-stub/chain";
import { ARRIVAL_TRANSACTION_HASH, DEPOSIT_COUNT, LONG_TRANSACTION_HASH, UNREADABLE_TRANSACTION_HASH } from "./api-stub/transactions";

test.describe("Transaction", () => {
  test("says in words what the transaction does and who paid for it", async ({ page }) => {
    await page.goto(`/transactions/${TRANSACTION_HASH}`);

    await expect(page.getByRole("heading", { name: "Transaction 6D6620…0C83" })).toBeVisible();
    await expect(messages(page)).toHaveCount(1);
    await expect(messages(page).first()).toContainText("Example Exchange sends 2.5 AKT to akash1qvsus5…gv6gj6");
    await expect(messages(page).getByRole("link", { name: "akash1qvsus5…gv6gj6" })).toHaveAttribute(
      "href",
      /\/addresses\/akash1qvsus5qg8yhre7k2c78xkkw4nvqqgev7gv6gj6/
    );

    const details = page.getByRole("region", { name: "Details" });
    await expect(details).toContainText(TRANSACTION_HASH);
    await expect(details).toContainText("Dec 22, 2026, 18:16 UTC");
    await expect(details).toContainText("0.004654 AKT");
    await expect(details).toContainText("akash1grante…00fees for Example Exchange");
    await expect(details).toContainText("139,900 of 186,156 asked for");
    await expect(details).toContainText("(sequence 7)");
    await expect(details).toContainText("2 of these 3 must sign: akash1owner0…0owner, akash1provid…provid, akash1qvsus5…gv6gj6");
    await expect(details).toContainText("akash console");
    await expect(details).toContainText("30,074,377");
    await expect(details.getByRole("link", { name: "30,074,277" })).toHaveAttribute("href", new RegExp(`/blocks/${LATEST_HEIGHT}`));
    await expect(page.getByRole("note", { name: "Why it failed" })).toBeHidden();
  });

  test("says why a transaction failed and which message caused it", async ({ page }) => {
    await page.goto(`/transactions/${FAILED_TRANSACTION_HASH}`);

    const failure = page.getByRole("note", { name: "Why it failed" });
    await expect(failure).toContainText("This transaction failed, so none of its messages took effect.");
    await expect(failure).toContainText("bid not open");
    await expect(failure).not.toContainText("failed to execute message");
    await expect(failure).toContainText("Error code 12, from market");
    await expect(messages(page).nth(0)).not.toContainText("Failed here");
    await expect(messages(page).nth(1)).toContainText("Failed here");
    await expect(page.getByRole("region", { name: "Details" })).not.toContainText("Valid until block");
    await expect(page.getByRole("region", { name: "Events" })).toBeHidden();
  });

  test("names a token from another chain only when it came a known way", async ({ page }) => {
    await page.goto(`/transactions/${ARRIVAL_TRANSACTION_HASH}`);

    await expect(messages(page).nth(0)).toContainText("delivers 2.5 ATOM (via Osmosis) from osmo1sender on Osmosis to akash1qvsus5…gv6gj6");
    await expect(messages(page).nth(1)).toContainText("delivers 2500000 of another chain's token transfer/channel-9/uakt from osmo1sender");
  });

  test("leads to the route a transfer took, by its channel when the chain is not known", async ({ page }) => {
    let areChainsKnown = false;
    await page.route("**/explorer/v1/ibc-channels", route => (areChainsKnown ? route.fallback() : route.fulfill({ status: 404, json: {} })));
    await page.goto(`/transactions/${ARRIVAL_TRANSACTION_HASH}`);
    await expect(messages(page).nth(0)).toContainText("from osmo1sender on another chain over channel-9 to");

    areChainsKnown = true;
    await page.reload();
    await messages(page).nth(0).getByRole("link", { name: "Osmosis", exact: true }).click();
    await expect(page).toHaveURL(/\/chains\/9/);
  });

  test("opens the details of a message and its raw data", async ({ page }) => {
    await page.goto(`/transactions/${FAILED_TRANSACTION_HASH}`);

    const deployment = messages(page).first();
    await expect(deployment).toContainText("creates deployment 1797993611466 with a deposit of 0.5 ACT");
    await expect(deployment.getByRole("link", { name: "1797993611466" })).toHaveAttribute(
      "href",
      /\/addresses\/akash1owner000000000000000000000000000owner\/deployments\/1797993611466/
    );
    await expect(deployment).not.toContainText("westcoast");

    await deployment.getByRole("button", { name: "Details" }).click();
    await expect(deployment).toContainText("westcoast");
    await expect(deployment).toContainText("17.2 GB");

    await deployment.getByRole("button", { name: "Raw data" }).click();
    await expect(deployment).toContainText('"groups"');
    await expect(deployment.getByRole("button", { name: "Details" })).toHaveAttribute("aria-expanded", "false");

    await deployment.getByRole("button", { name: "Raw data" }).click();
    await expect(deployment).not.toContainText("westcoast");
  });

  test("tells what was done on behalf of another account, and shows the data of a message it cannot describe", async ({ page }) => {
    await page.goto(`/transactions/${UNREADABLE_TRANSACTION_HASH}`);

    const [authorized, unknown, unavailable] = [0, 1, 2].map(index => messages(page).nth(index));
    await expect(authorized).toContainText("akash1owner0…0owner uses the permission it was given to do the following");
    await expect(authorized.getByRole("listitem").nth(0)).toHaveText("Example Exchange stakes 1.055002 AKT with Cirrus");
    await expect(authorized.getByRole("link", { name: "Cirrus" })).toHaveAttribute("href", /\/validators\/akashvaloper1cirrus/);
    await expect(authorized.getByRole("listitem").nth(1)).toHaveText("Something new");
    await expect(unknown).toContainText("Requested speed");
    await expect(unknown).toContainText("fast");
    await expect(unavailable).toContainText("What this message holds is not available.");
    await expect(unavailable.getByRole("button")).toHaveCount(0);
  });

  test("shows the messages of a long transaction in steps", async ({ page }) => {
    await page.goto(`/transactions/${LONG_TRANSACTION_HASH}`);

    await expect(messages(page)).toHaveCount(20);
    await expect(messages(page).first().getByRole("link", { name: "proposal 354" })).toHaveAttribute("href", "/proposals/354");
    await page.getByRole("button", { name: "Show more messages" }).click();

    await expect(messages(page)).toHaveCount(DEPOSIT_COUNT);
    await expect(page.getByRole("button", { name: "Show more messages" })).toBeHidden();
  });

  test("opens the events on request", async ({ page }) => {
    await page.goto(`/transactions/${TRANSACTION_HASH}`);

    const events = page.getByRole("region", { name: "Events" });
    await expect(events.getByRole("listitem")).toHaveCount(0);
    await events.getByRole("button", { name: "Show" }).click();

    await expect(events.getByRole("listitem")).toHaveCount(20);
    await expect(events.getByRole("listitem").first()).toContainText("transfer");
    await expect(events.getByRole("listitem").first()).toContainText("2.5 AKT");
    await events.getByRole("button", { name: "Show more events" }).click();
    await expect(events.getByRole("listitem")).toHaveCount(21);

    await events.getByRole("button", { name: "Hide" }).click();
    await expect(events.getByRole("listitem")).toHaveCount(0);
  });

  test("shows a transaction that was just sent once it is indexed", async ({ page }) => {
    let isIndexed = false;
    await page.clock.install();
    await page.route(`**/explorer/v1/transactions/${TRANSACTION_HASH}`, route =>
      isIndexed ? route.fallback() : route.fulfill({ status: 404, json: { message: "Not found" } })
    );
    await page.goto(`/transactions/${TRANSACTION_HASH}`);
    await expect(page.getByText("This transaction is not indexed.", { exact: false })).toBeVisible();

    isIndexed = true;
    await page.clock.runFor(7_000);

    await expect(messages(page)).toHaveCount(1);
  });

  test("offers a retry when the transaction cannot be loaded", async ({ page }) => {
    let isApiDown = true;
    await page.route(`**/explorer/v1/transactions/${TRANSACTION_HASH}`, route => (isApiDown ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
    await page.goto(`/transactions/${TRANSACTION_HASH}`);

    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    isApiDown = false;
    await retry.click();

    await expect(messages(page)).toHaveCount(1);
  });
});

function messages(page: Page) {
  return page.getByRole("region", { name: "Messages" }).locator("ol > li");
}
