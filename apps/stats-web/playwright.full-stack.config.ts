import { PORTS } from "./tests/full-stack/ports";
import browserTests from "./playwright.config";

const APP_URL = `http://localhost:${PORTS.app}`;
const GATEWAY_URL = `http://localhost:${PORTS.gateway}`;
const { env } = browserTests.webServer as { env: Record<string, string> };

/** The same app and browser as the browser tests, with the real indexer behind it instead of the stub. */
export default {
  ...browserTests,
  testDir: "./tests/full-stack",
  globalSetup: "./tests/full-stack/global-setup.ts",
  use: { ...browserTests.use, baseURL: APP_URL },
  webServer: {
    ...browserTests.webServer,
    command: `npm run build && npm run start -- -p ${PORTS.app}`,
    url: `${APP_URL}/api/healthz`,
    env: Object.fromEntries(
      Object.entries(env).map(([name, value]) => [name, /^http:\/\/localhost:\d+/.test(value) ? value.replace(/^http:\/\/localhost:\d+/, GATEWAY_URL) : value])
    )
  }
};
