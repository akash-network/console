import { serve } from "@hono/node-server";
import { describe, it, vi } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { container } from "tsyringe";

import { startJobQueues } from "@src/app/providers/jobs.provider";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { JobQueueService } from "@src/core";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { DockerAppRuntimeService } from "@src/git-deployment/services/app-runtime/docker-app-runtime.service";
import { app } from "@src/rest-app";

import { fileIntoPersonalOrganization } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { FakeGithub } from "@test/services/fake-github";

const IS_LAB = process.env.GIT_DEPLOYMENTS_LAB === "true";
const STATE_DIR = process.env.GIT_DEPLOYMENTS_LAB_DIR ?? "/tmp/git-deployments-lab";
const API_PORT = Number(process.env.GIT_DEPLOYMENTS_LAB_API_PORT ?? 3987);
const GITHUB_PORT = Number(process.env.GIT_DEPLOYMENTS_LAB_GITHUB_PORT ?? 3988);
const WEB_URL = process.env.GIT_DEPLOYMENTS_LAB_WEB_URL ?? "http://localhost:3107";
const WEBHOOK_SECRET = "git-deployments-lab-webhook-secret";
const MAX_SERVE_MS = 4 * 60 * 60 * 1000;

const SERVER_JS = (greeting: string) => `const http = require("node:http");
http
  .createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Hello Akash</title><body style='font-family: system-ui; display: grid; place-items: center; height: 100vh; margin: 0'><h1>${greeting}</h1></body>");
  })
  .listen(process.env.PORT, () => console.log("listening on " + process.env.PORT));
`;

const NODE_APP = (greeting: string) => ({
  "package.json": JSON.stringify(
    { name: "hello-akash", version: "1.0.0", private: true, scripts: { start: "node server.js" }, engines: { node: "22.x" } },
    null,
    2
  ),
  "package-lock.json": JSON.stringify(
    {
      name: "hello-akash",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "hello-akash", version: "1.0.0", engines: { node: "22.x" } } }
    },
    null,
    2
  ),
  "server.js": SERVER_JS(greeting),
  Procfile: "web: node server.js\n"
});

if (IS_LAB) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });

  Object.assign(process.env, {
    GIT_DEPLOYMENTS_RUNTIME: "docker",
    GIT_DEPLOYMENTS_REGISTRY_HOST: process.env.GIT_DEPLOYMENTS_REGISTRY_HOST ?? "localhost:5055",
    GIT_DEPLOYMENTS_REGISTRY_INSECURE: "true",
    GIT_DEPLOYMENTS_CALLBACK_BASE_URL: `http://localhost:${API_PORT}`,
    GIT_DEPLOYMENTS_DEPLOY_TIMEOUT_MINUTES: "2",
    GITHUB_API_URL: `http://localhost:${GITHUB_PORT}`,
    GITHUB_WEB_URL: `http://localhost:${GITHUB_PORT}`,
    GITHUB_APP_ID: "1",
    GITHUB_APP_SLUG: "akash-console-lab",
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_CLIENT_ID: "lab-client-id",
    GITHUB_APP_CLIENT_SECRET: "lab-client-secret",
    GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET
  });
}

/**
 * Not a test: with GIT_DEPLOYMENTS_LAB=true it serves the API, with job workers, a stand-in GitHub and the Docker runtime, until a stop file appears.
 * The browser lab in apps/deploy-web/tests/ui/git-deployments-lab drives it. See that folder's README.
 */
describe.runIf(IS_LAB)("git deployments lab server", () => {
  it(
    "serves the api until the stop file appears",
    async () => {
      const tokens = new Map<string, string>();
      vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
        async header => tokens.get(header.replace(/^Bearer +/i, "")) ?? null
      );
      vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockReturnValue(true);
      await startJobQueues();
      await container.resolve(JobQueueService).startWorkers({ concurrency: 2, pollingIntervalSeconds: 0.5 });

      const github = await new FakeGithub({
        port: GITHUB_PORT,
        consoleUrl: WEB_URL,
        webhookUrl: `http://localhost:${API_PORT}/v1/github/webhooks`,
        webhookSecret: WEBHOOK_SECRET
      }).start();
      github.createRepository("acme/hello-akash", NODE_APP("Hello from Akash"), { isPrivate: true });
      github.createRepository("acme/public-site", NODE_APP("A public repository"));

      const user = await seedUser({ emailVerified: true, userId: "auth0|gitdeploymentslabowner0000", username: "ada", email: "ada@example.com" });
      const organization = await fileIntoPersonalOrganization(user);
      const actor = { token: randomBytes(32).toString("hex"), user, organizationId: organization.id };
      tokens.set(actor.token, user.userId!);

      const server = serve({ fetch: app.fetch, port: API_PORT, hostname: "0.0.0.0" });
      const control = serve({
        port: API_PORT + 2,
        hostname: "127.0.0.1",
        fetch: async request => {
          const { repository, greeting, message } = (await request.json()) as { repository: string; greeting: string; message: string };
          const sha = await github.push(repository, { "server.js": SERVER_JS(greeting) }, message);

          return Response.json({ sha });
        }
      });

      mkdirSync(STATE_DIR, { recursive: true });
      rmSync(`${STATE_DIR}/stop`, { force: true });
      writeFileSync(
        `${STATE_DIR}/state.json`,
        JSON.stringify(
          { apiUrl: `http://localhost:${API_PORT}`, pushUrl: `http://127.0.0.1:${API_PORT + 2}`, githubUrl: github.url, webUrl: WEB_URL, actor },
          null,
          2
        )
      );

      try {
        const startedAt = Date.now();
        while (!existsSync(`${STATE_DIR}/stop`) && Date.now() - startedAt < MAX_SERVE_MS) await sleep(500);
      } finally {
        server.close();
        control.close();
        await github.close();
        await container.resolve(JobQueueService).dispose();
        await removeLabApps();
      }
    },
    MAX_SERVE_MS + 60_000
  );
});

async function removeLabApps() {
  const runtime = container.resolve(DockerAppRuntimeService);
  const apps = await container.resolve(AppRepository).unscoped("git-deployment-builds").find();

  await Promise.all(apps.map(app => runtime.remove(app)));
}
