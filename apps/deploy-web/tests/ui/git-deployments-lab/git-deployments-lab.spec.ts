import { generateSessionCookie } from "@auth0/nextjs-auth0/testing";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STATE_DIR = process.env.GIT_DEPLOYMENTS_LAB_DIR ?? "/tmp/git-deployments-lab";
const SHOTS_DIR = process.env.GIT_DEPLOYMENTS_LAB_SHOTS ?? join(__dirname, "../../../test-results/git-deployments-lab");
const SESSION_SECRET = process.env.GIT_DEPLOYMENTS_LAB_SESSION_SECRET ?? "git-deployments-lab-session-secret-not-a-real-secret";
const BUILD_TIMEOUT = 240_000;

type LabState = {
  apiUrl: string;
  pushUrl: string;
  githubUrl: string;
  webUrl: string;
  actor: { token: string; organizationId: string; user: { id: string; userId: string; email: string; username: string } };
};

const lab = JSON.parse(readFileSync(join(STATE_DIR, "state.json"), "utf8")) as LabState;

test.describe("Git deployments, from repository to running app", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(15 * 60_000);

  let context: BrowserContext;
  let page: Page;
  let shotNumber = 0;

  test.beforeAll(async ({ browser }) => {
    mkdirSync(SHOTS_DIR, { recursive: true });
    await asActor("POST", "/v1/user/skipOnboarding");
    await asActor("POST", "/v1/user/acceptFairUsePolicy");

    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "light" });
    await signIn(context);
    await context.route(/blockchain-status/, route => route.fulfill({ json: { isBlockchainReachable: true } }));
    await context.route(/js\.stripe\.com/, route => route.fulfill({ contentType: "text/javascript", body: "window.Stripe = () => ({});" }));
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test("connects a GitHub account and lists the repositories it shares", async () => {
    await page.goto(`${lab.webUrl}/new-deployment`, { timeout: 180_000 });
    await expect(page.getByRole("heading", { name: "What do you want to deploy?" })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole("link", { name: "Apps", exact: true })).toHaveCount(0);
    await shot("new-deployment", { fullPage: true });

    await page.getByRole("button", { name: "Deploy a Git repository" }).click();
    await expect(page.getByRole("button", { name: "Connect GitHub" })).toBeVisible({ timeout: 180_000 });
    await shot("import-connect-github");

    await page.getByRole("button", { name: "Connect GitHub" }).click();
    await expect(page.getByRole("heading", { name: "Authorize Akash Console" })).toBeVisible();
    await shot("github-authorize-screen");

    await page.getByRole("link", { name: "Authorize" }).click();
    await expect(page.getByRole("heading", { name: "Choose a GitHub account" })).toBeVisible({ timeout: 180_000 });
    await shot("github-choose-account");

    await page.getByRole("button", { name: "Connect acme" }).click();
    await expect(page.getByRole("button", { name: "Import acme/hello-akash" })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole("button", { name: "Import acme/public-site" })).toBeVisible();
    await shot("import-repositories");
  });

  test("imports a private repository, builds it and serves it", async () => {
    await page.getByRole("button", { name: "Import acme/hello-akash" }).click();
    await expect(page.getByText("Detected:")).toContainText("Node.js");
    await expect(page.getByLabel("App name")).toHaveValue("hello-akash");
    await page.getByLabel("Environment variables").fill("GREETING_STYLE=friendly");
    await shot("import-configure");

    await page.getByRole("button", { name: "Deploy", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Build log" })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByText("Building with Cloud Native Buildpacks")).toBeVisible({ timeout: BUILD_TIMEOUT });
    await shot("deployment-building");

    await expect(statusIn(page)).toHaveAttribute("data-status", "ready", { timeout: BUILD_TIMEOUT });
    await expect(page.getByRole("link", { name: "Visit" })).toBeVisible();
    await shot("deployment-ready");

    await expectRunningApp("Hello from Akash", "running-app-first-deploy");
  });

  test("redeploys on a push to the production branch, on the same address", async () => {
    await page.goto(`${lab.webUrl}/deployments`, { timeout: 180_000 });
    await expect(page.getByRole("link", { name: "hello-akash", exact: true })).toBeVisible({ timeout: 180_000 });
    await shot("deployments-list");

    await page.getByRole("link", { name: "hello-akash", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Builds" })).toBeVisible({ timeout: 180_000 });
    const addressBefore = (await findApp("hello-akash")).productionUrl;
    await shot("app-overview");

    await pushGreeting("acme/hello-akash", "Hello again, from a push", "Change the greeting");
    await expect(page.getByRole("link", { name: "Change the greeting" })).toBeVisible({ timeout: 30_000 });
    await shot("app-push-building");

    await expect.poll(async () => (await findApp("hello-akash")).latestBuild?.status, { timeout: BUILD_TIMEOUT }).toBe("ready");
    await expect(page.getByText("Current")).toBeVisible();
    await shot("app-push-deployed");

    expect((await findApp("hello-akash")).productionUrl).toBe(addressBefore);
    await expectRunningApp("Hello again, from a push", "running-app-after-push");
  });

  test("rolls production back to an earlier deployment without building", async () => {
    await page.goto(appUrl(await findApp("hello-akash")));
    await page.getByRole("button", { name: "Roll back" }).click();
    await expect(page.getByText("Roll production back?")).toBeVisible();
    await shot("rollback-confirm");

    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(async () => (await findApp("hello-akash")).latestBuild, { timeout: 120_000 }).toMatchObject({ trigger: "rollback", status: "ready" });
    await expect(page.getByText("Rollback", { exact: true })).toBeVisible();
    await shot("app-rolled-back");

    await expectRunningApp("Hello from Akash", "running-app-after-rollback");
  });

  test("imports a public repository by its address", async () => {
    await page.goto(`${lab.webUrl}/apps/new`);
    await page.getByLabel("Repository address").fill("acme/public-site");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("App name")).toHaveValue("public-site");
    await page.getByRole("button", { name: "Deploy", exact: true }).click();
    await expect(statusIn(page)).toHaveAttribute("data-status", "ready", { timeout: BUILD_TIMEOUT });

    await page.goto(appUrl(await findApp("public-site")));
    await expect(page.getByText("This App does not deploy on push")).toBeVisible({ timeout: 180_000 });
    await shot("app-public-repository");

    await page.goto(`${lab.webUrl}/deployments`);
    await expect(page.getByRole("link", { name: "hello-akash", exact: true })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole("link", { name: "public-site", exact: true })).toBeVisible();
    await shot("deployments-list-two");

    await page.evaluate(() => localStorage.setItem("deploymentsViewMode", JSON.stringify("list")));
    await page.reload();
    await expect(page.getByRole("columnheader", { name: "Hardware" })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole("link", { name: "public-site", exact: true })).toBeVisible();
    await shot("deployments-table");
    await page.evaluate(() => localStorage.removeItem("deploymentsViewMode"));
  });

  test("deletes an App and stops what it runs", async () => {
    const app = await findApp("public-site");
    await page.goto(appUrl(app));
    await page.getByRole("button", { name: "Delete App" }).click();
    await expect(page.getByText("Delete public-site?")).toBeVisible();
    await shot("delete-confirm");

    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(page).toHaveURL(`${lab.webUrl}/deployments`, { timeout: 60_000 });
    await expect(page.getByRole("link", { name: "public-site", exact: true })).toHaveCount(0);
    await expect(fetch(app.productionUrl!)).rejects.toThrow();
  });

  async function shot(name: string, { fullPage = false }: { fullPage?: boolean } = {}) {
    shotNumber += 1;
    await page.waitForFunction(() => !document.querySelector('[data-testid="app-boot-loading"].opacity-100'));
    await page.waitForTimeout(400);
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.screenshot({ path: join(SHOTS_DIR, `${String(shotNumber).padStart(2, "0")}-${name}.png`), fullPage });
  }

  async function expectRunningApp(greeting: string, shotName: string) {
    const app = await findApp("hello-akash");
    const running = await context.newPage();
    await running.setViewportSize({ width: 960, height: 420 });
    await running.goto(app.productionUrl!);
    await expect(running.getByRole("heading", { name: greeting })).toBeVisible();
    shotNumber += 1;
    await running.screenshot({ path: join(SHOTS_DIR, `${String(shotNumber).padStart(2, "0")}-${shotName}.png`) });
    await running.close();
  }
});

function statusIn(page: Page) {
  return page.locator("h1 ~ [data-status]").first();
}

function appUrl(app: { id: string }) {
  return `${lab.webUrl}/apps/${app.id}`;
}

async function findApp(name: string) {
  const { data } = (await asActor("GET", "/v1/apps")) as {
    data: Array<{ id: string; name: string; productionUrl: string | null; latestBuild: { status: string; trigger: string } | null }>;
  };
  const app = data.find(candidate => candidate.name === name);
  if (!app) throw new Error(`No App named ${name}`);

  return app;
}

async function pushGreeting(repository: string, greeting: string, message: string) {
  const response = await fetch(lab.pushUrl, { method: "POST", body: JSON.stringify({ repository, greeting, message }) });
  expect(response.ok).toBe(true);
}

async function asActor(method: string, path: string): Promise<unknown> {
  const response = await fetch(`${lab.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${lab.actor.token}`, "x-organization-id": lab.actor.organizationId, "content-type": "application/json" },
    body: method === "GET" ? undefined : "{}"
  });
  const text = await response.text();

  return text ? JSON.parse(text) : undefined;
}

/** There is no identity provider in the lab, so the session is a cookie signed with the web server's throwaway secret, carrying the lab actor's API token. */
async function signIn(context: BrowserContext) {
  const { user, token, organizationId } = lab.actor;
  const session = await generateSessionCookie(
    {
      user: { sub: user.userId, email: user.email, email_verified: true, nickname: user.username, name: user.username },
      accessToken: token,
      accessTokenExpiresAt: Math.floor(Date.now() / 1000) + 24 * 60 * 60
    },
    { secret: SESSION_SECRET }
  );
  const url = lab.webUrl;

  await context.addCookies([
    { name: "appSession", value: session, url },
    { name: "console_org", value: organizationId, url }
  ]);
}
