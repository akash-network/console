import { defineConfig, devices } from "@playwright/test";

import { API_STUB_URL } from "./tests/browser/api-stub/api-stub";

const APP_PORT = 3101;
const APP_URL = `http://localhost:${APP_PORT}`;

export default defineConfig({
  testDir: "./tests/browser",
  globalSetup: "./tests/browser/global-setup.ts",
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    timezoneId: "UTC",
    locale: "en-US"
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: "chromium" } }],
  webServer: {
    command: `npm run build && npm run start -- -p ${APP_PORT}`,
    url: `${APP_URL}/api/healthz`,
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
    env: {
      BASE_API_MAINNET_URL: API_STUB_URL,
      BASE_API_SANDBOX_URL: API_STUB_URL,
      BASE_API_TESTNET_URL: API_STUB_URL,
      NEXT_PUBLIC_API_BASE_URL: API_STUB_URL,
      NEXT_PUBLIC_BASE_API_MAINNET_URL: API_STUB_URL,
      NEXT_PUBLIC_BASE_API_SANDBOX_URL: API_STUB_URL,
      NEXT_PUBLIC_BASE_API_TESTNET_URL: API_STUB_URL,
      NEXT_PUBLIC_UNLEASH_ENABLE_ALL: "false",
      NEXT_PUBLIC_UNLEASH_FRONTEND_API_URL: `${API_STUB_URL}/unleash`,
      NEXT_PUBLIC_UNLEASH_FRONTEND_API_TOKEN: "browser-tests",
      NEXT_PUBLIC_SENTRY_DSN: "",
      NEXT_TELEMETRY_DISABLED: "1"
    }
  }
});
