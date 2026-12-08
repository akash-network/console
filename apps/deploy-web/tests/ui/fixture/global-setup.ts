import type { Browser } from "@playwright/test";
import { chromium } from "@playwright/test";

import { loginExistingUser } from "../actions/auth";
import { topUpTestUserWhenBalanceIsLow } from "../actions/balance";
import { openSignedOutPage } from "./base-test";
import { testEnvConfig } from "./test-env.config";

/** CI installs chromium with `--no-shell`; see global-teardown for why the channel is pinned. */
const BROWSER_CHANNEL = "chromium";

/**
 * Specs run in file order and the deploying ones come before the only spec that buys credits, so without this a
 * drained TEST_USER fails every deploy spec of the run. It warns rather than fails, since the deploy specs report it anyway.
 */
export default async function fundTestUserForTheRun() {
  if (!testEnvConfig.TEST_USER_EMAIL || !testEnvConfig.TEST_USER_PASSWORD) return;

  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ channel: BROWSER_CHANNEL });
    const page = await openSignedOutPage(browser);

    await loginExistingUser(page);

    const addedUsd = await topUpTestUserWhenBalanceIsLow(page);

    if (addedUsd) {
      console.warn(`[global-setup] the test account was low on credits, added $${addedUsd}`);
    }
  } catch (error) {
    console.warn(`[global-setup] could not top up the test account: ${error instanceof Error ? error.message : error}`);
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
