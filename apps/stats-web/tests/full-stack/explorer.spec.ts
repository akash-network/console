import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { activeValidators, blocks, channels, tally, transactions, transfer, vote } from "./chain-facts";
import { BROWSED_ACCOUNT, LAST_HEIGHT, PROPOSAL_HEIGHT } from "./recorded-chain";

test.describe("Explorer over the real indexer", () => {
  test("lists every transaction of the chain, the latest block first", async ({ page }) => {
    const expected = [...blocks].reverse().flatMap(({ transactions }) => transactions.map(({ hash }) => hash));
    await page.goto("/transactions");
    const listed: string[] = [];

    for (let pageStart = 0; pageStart < expected.length; pageStart = listed.length) {
      await expect(transactionLinks(page).first()).toHaveAttribute("href", new RegExp(expected[pageStart]));
      listed.push(...(await transactionLinks(page).evaluateAll(links => links.map(link => link.getAttribute("href")!.match(/[0-9A-F]{64}/)![0]))));
      if (listed.length < expected.length) await page.getByRole("link", { name: "Older" }).click();
    }

    expect(listed).toEqual(expected);
  });

  test("shows each block with its hash and transactions", async ({ page }) => {
    for (const { height, hash, transactions } of blocks.filter(
      ({ height }) => height === PROPOSAL_HEIGHT || height === vote.height || height === LAST_HEIGHT
    )) {
      await page.goto(`/blocks/${height}`);

      await expect(page.getByRole("region", { name: "Details" })).toContainText(hash);
      await expect(page.getByRole("table", { name: "Transactions" }).getByRole("link")).toHaveCount(transactions.length);
      await expect(page.getByRole("table", { name: "Transactions" }).getByTitle(/./).filter({ hasText: "Failed" })).toHaveCount(
        transactions.filter(({ code }) => code !== 0).length
      );
    }
  });

  test("tells how a transaction failed", async ({ page }) => {
    const failed = transactions.find(({ code }) => code !== 0)!;
    await page.goto(`/transactions/${failed.hash}`);

    await expect(page.getByRole("note", { name: "Why it failed" })).toContainText(`Error code ${failed.code}`);
  });

  test("follows a vote from its transaction to the proposal, its votes and the voter", async ({ page }) => {
    const { proposalId, voter } = vote.message;
    expect(voter).toBe(BROWSED_ACCOUNT);
    await page.goto(`/transactions/${vote.hash}`);
    await expect(page.getByRole("region", { name: "Messages" })).toContainText(`votes Yes on proposal ${proposalId}`);

    await page.goto(`/proposals/${proposalId}`);
    const result = page.getByRole("region", { name: "Result" });
    await expect(result).toContainText(inMillions(tally.yesCount));

    await page.goto(`/proposals/${proposalId}/votes`);
    await page.getByRole("button", { name: "All accounts" }).click();
    await expect(page.getByRole("link", { name: voter.slice(0, 12) })).toHaveAttribute("href", new RegExp(voter));

    await page.goto(`/addresses/${voter}/activity`);
    await expect(page.locator(`a[href*="${vote.hash}"]`).first()).toBeVisible();
  });

  test("names the chain a transfer goes to", async ({ page }) => {
    await page.goto(`/transactions/${transfer.hash}`);

    const messages = page.getByRole("region", { name: "Messages" });
    await expect(messages).toContainText(transfer.message.receiver.slice(0, 10));
    await expect(messages.getByRole("link", { name: /Osmosis|Cosmos Hub|Kava|Cronos/ })).toHaveAttribute(
      "href",
      new RegExp(`/chains/${transfer.message.sourceChannel.replace("channel-", "")}`)
    );
  });

  test("ranks the active validators by their stake and shows who stakes with them", async ({ page }) => {
    await page.goto("/validators");
    const names = page.getByRole("table", { name: "Validators" }).getByRole("link");
    await expect(names).toHaveText(activeValidators.map(({ description }) => description.moniker.trim()));

    await names.first().click();
    await expect(page.getByRole("region", { name: "Voting power", exact: true })).toContainText(inMillions(activeValidators[0].tokens));
    await page.getByRole("navigation", { name: "Validator" }).getByRole("link", { name: "Stake" }).click();
    await expect(page.getByRole("table", { name: "Delegators" }).getByRole("link").first()).toBeVisible();
  });

  test("knows every channel to another chain", async ({ page }) => {
    await page.goto("/chains");

    const tabs = page.getByRole("button", { name: /^(Open|Not working) \d+$/ });
    await expect(tabs).toHaveCount(2);
    const counts = await tabs.evaluateAll(buttons => buttons.map(button => Number(button.textContent!.match(/\d+/)![0])));
    expect(counts[0] + counts[1]).toBe(channels.length);
    expect(counts[0]).toBeGreaterThan(0);
  });

  test("states the settings of the network as of the last block", async ({ page }) => {
    await page.goto("/network");

    await expect(page.getByText(`As of block ${LAST_HEIGHT.toLocaleString("en-US")}`)).toBeVisible();
    await expect(page.getByText("akashnet-2")).toBeVisible();
  });

  test("loads every page", async ({ page }) => {
    const [{ operatorAddress }] = activeValidators;
    const paths = [
      "/explorer",
      "/blocks",
      "/transactions/trends",
      "/validators/concentration",
      `/validators/${operatorAddress}`,
      "/proposals",
      "/accounts",
      "/accounts/active",
      `/addresses/${BROWSED_ACCOUNT}/activity`,
      "/tokens",
      "/tokens/uakt",
      `/chains/${transfer.message.sourceChannel.replace("channel-", "")}`
    ];

    for (const path of paths) {
      const failures: string[] = [];
      page.on("response", response => {
        if (response.url().includes("/explorer/v1/") && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
      });
      const document = await page.goto(path);
      expect(document?.status(), path).toBe(200);
      await page.waitForLoadState("networkidle");

      await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
      await expect(page.getByText("Couldn't load"), path).toHaveCount(0);
      expect(failures, path).toEqual([]);
      page.removeAllListeners("response");
    }
  });
});

function transactionLinks(page: Page) {
  return page.getByRole("table", { name: "Transactions" }).locator('a[href*="/transactions/"]');
}

function inMillions(uakt: string): string {
  return `${(Number(uakt) / 1e12).toFixed(2)}M AKT`;
}
