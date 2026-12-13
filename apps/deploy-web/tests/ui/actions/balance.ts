import type { Page } from "@playwright/test";

import { expect } from "../fixture/base-test";
import { AddCreditsSheetPage } from "../pages/AddCreditsSheetPage";
import { BillingPage } from "../pages/BillingPage";
import { parseBalance } from "./parse-balance";

/** Every spec that deploys as TEST_USER draws on this one shared balance, so the run tops it up before the first of them. */
export const MIN_TEST_USER_BALANCE_USD = 25;

export const TEST_USER_TOP_UP_USD = 100;

export async function readAvailableBalance(billingPage: BillingPage): Promise<number> {
  await expect(billingPage.getAvailableBalance()).toBeVisible({ timeout: 15_000 });
  return parseBalance(await billingPage.getAvailableBalance().textContent());
}

/** Pays with the saved card TEST_USER keeps on file, and returns the amount added: zero when the balance already covers a run. */
export async function topUpTestUserWhenBalanceIsLow(page: Page): Promise<number> {
  const billingPage = new BillingPage(page);
  const addCreditsSheet = new AddCreditsSheetPage(page);

  await billingPage.goto();
  await billingPage.waitForPage();
  await billingPage.openAddToBalance();

  if ((await readAvailableBalance(billingPage)) >= MIN_TEST_USER_BALANCE_USD) return 0;

  await billingPage.submitPayment(String(TEST_USER_TOP_UP_USD));
  await expect(addCreditsSheet.getPurchaseConfirmation()).toBeVisible({ timeout: 60_000 });
  await addCreditsSheet.dismissPurchaseConfirmation();

  return TEST_USER_TOP_UP_USD;
}
