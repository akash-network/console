import { expect, test } from "@playwright/test";

import { appendRuntimeDiagnostics, collectRuntimeDiagnostics, RUN_TOKEN, unexpectedPrivilegedEnvironment } from "./fixture/runtime-diagnostics";
import { testEnvConfig } from "./fixture/test-env.config";

/**
 * Preflight for the UI suite.
 *
 * Two things make a whole e2e run uninterpretable rather than merely red: the deployment under test is not actually
 * serving the console, or the runner did not expose the fixture configuration. Both are checked here before the
 * specs that would otherwise time out one by one, and the runner context is logged redacted so the log of a failing
 * run is enough to tell an environment problem from a product regression.
 */

test("the deployment under test serves the console", async ({ request }) => {
  test.skip(!process.env.BASE_URL, "BASE_URL is not set, so there is no deployment to probe");
  test.setTimeout(30_000);

  const response = await request.get(testEnvConfig.BASE_URL, { fail: false, maxRedirects: 10, timeout: 20_000 });

  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("text/html");
});

test("the runner exposes a usable fixture configuration", async ({}, testInfo) => {
  test.setTimeout(30_000);

  // Both values are fed to URL and API builders that fail much later with a confusing message when they were typed
  // with a scheme or an address, so the shape is checked here instead.
  expect(testEnvConfig.AUTH0_M2M_DOMAIN).not.toMatch(/^https?:\/\//);
  expect(testEnvConfig.E2E_INBOX_EMAIL_DOMAIN).not.toMatch(/[/@]/);

  const lines = collectRuntimeDiagnostics();
  const privileged = unexpectedPrivilegedEnvironment();
  if (privileged.length > 0) {
    testInfo.annotations.push({
      type: "runner-overprivileged",
      description: `deploy-only variables are visible to the UI suite: ${privileged.join(", ")}`
    });
  }

  process.stdout.write(`${lines.join("\n")}\n`);
  appendRuntimeDiagnostics(lines);

  expect(lines.some(line => line.includes(`[${RUN_TOKEN}] host=`))).toBe(true);
});
