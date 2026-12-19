import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import createError from "http-errors";
import { createVerify, generateKeyPairSync } from "node:crypto";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { envSchema } from "@src/git-deployment/config/env.config";
import type { GithubSharedTokenBudget } from "@src/git-deployment/services/github-shared-token-budget/github-shared-token-budget.service";
import { GithubService, MAX_REPOSITORY_FILE_BYTES } from "./github.service";

const API_URL = "https://github-api.example.com";
const WEB_URL = "https://github-web.example.com";
const REPOSITORY = { owner: "akash-network", name: "console" };
const GITHUB_HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "akash-console" };
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" }
});
const APP_SETTINGS = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_SLUG: "akash-console",
  GITHUB_APP_PRIVATE_KEY: privateKey,
  GITHUB_APP_CLIENT_ID: "Iv1.client-id",
  GITHUB_APP_CLIENT_SECRET: "client-secret",
  GITHUB_APP_WEBHOOK_SECRET: "webhook-secret"
};
const NOT_CONFIGURED = { status: 503, message: "GitHub is not connected to this Console environment", errorCode: "github_app_not_configured" };

describe(GithubService.name, () => {
  describe("app", () => {
    it("returns the GitHub App credentials when every setting is present", () => {
      const { service } = setup({ settings: APP_SETTINGS });

      expect(service.app).toEqual({
        appId: "12345",
        slug: "akash-console",
        privateKey,
        clientId: "Iv1.client-id",
        clientSecret: "client-secret",
        webhookSecret: "webhook-secret"
      });
    });

    it.each(Object.keys(APP_SETTINGS))("returns undefined when %s is missing", setting => {
      const { service } = setup({ settings: { ...APP_SETTINGS, [setting]: undefined } });

      expect(service.app).toBeUndefined();
    });
  });

  describe("installUrl", () => {
    it("returns GitHub's install screen for the app, carrying the state", () => {
      const { service } = setup({ settings: APP_SETTINGS });

      expect(service.installUrl("payload.signature")).toBe(`${WEB_URL}/apps/akash-console/installations/new?state=payload.signature`);
    });

    it("throws a 503 when the GitHub App is not configured", () => {
      const { service } = setup({});

      expect(() => service.installUrl("payload.signature")).toThrow(expect.objectContaining(NOT_CONFIGURED));
    });
  });

  describe("authorizeUrl", () => {
    it("returns GitHub's authorization screen for the app's client, carrying the state", () => {
      const { service } = setup({ settings: APP_SETTINGS });

      expect(service.authorizeUrl("payload.signature")).toBe(`${WEB_URL}/login/oauth/authorize?client_id=Iv1.client-id&state=payload.signature`);
    });

    it("throws a 503 when the GitHub App is not configured", () => {
      const { service } = setup({});

      expect(() => service.authorizeUrl("payload.signature")).toThrow(expect.objectContaining(NOT_CONFIGURED));
    });
  });

  describe("cloneUrl", () => {
    it("returns the repository's Git URL on GitHub", () => {
      const { service } = setup({});

      expect(service.cloneUrl(REPOSITORY)).toBe(`${WEB_URL}/akash-network/console.git`);
    });
  });

  describe("findInstallationsOfUser", () => {
    it("returns the installations whose every repository the user can read, exchanging the code for a user token first", async () => {
      const { service, fetchMock, requests } = setup({ settings: { ...APP_SETTINGS, GITHUB_PAT: "console-pat" } });
      serveInstallations(fetchMock, [
        { id: 111, login: "someone-else", type: "User", readableByUser: [1, 2], coveredByInstallation: [1, 2] },
        { id: 222, login: "akash-network", readableByUser: [3, 4, 5], coveredByInstallation: [3, 4, 5] }
      ]);

      const installations = await service.findInstallationsOfUser("oauth-code");

      expect(installations).toEqual([
        { installationId: "111", accountLogin: "someone-else", accountType: "User" },
        { installationId: "222", accountLogin: "akash-network", accountType: "Organization" }
      ]);
      expect(requests().slice(0, 2)).toEqual([
        {
          url: `${WEB_URL}/login/oauth/access_token`,
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: { client_id: "Iv1.client-id", client_secret: "client-secret", code: "oauth-code" },
          signal: expect.any(AbortSignal)
        },
        {
          url: `${API_URL}/user/installations?per_page=100`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer user-token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("lists the repositories of each installation first as the user, then as the installation", async () => {
      const { service, fetchMock, requests } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [1] }]);

      await service.findInstallationsOfUser("oauth-code");

      expect(requests().slice(2)).toEqual([
        {
          url: `${API_URL}/user/installations/222/repositories?per_page=100`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer user-token" },
          signal: expect.any(AbortSignal)
        },
        expect.objectContaining({ url: `${API_URL}/app/installations/222/access_tokens`, method: "POST", body: {} }),
        {
          url: `${API_URL}/installation/repositories?per_page=100`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_222" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("leaves out an installation covering repositories the user cannot read", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [
        { id: 111, login: "victim-org", readableByUser: [1], coveredByInstallation: [1, 2] },
        { id: 222, login: "akash-network", readableByUser: [3, 4, 5], coveredByInstallation: [3, 4, 5] }
      ]);

      const installations = await service.findInstallationsOfUser("oauth-code");

      expect(installations).toEqual([{ installationId: "222", accountLogin: "akash-network", accountType: "Organization" }]);
    });

    it("leaves out an installation whose repositories changed during the check even when both lists are the same length", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 111, login: "victim-org", readableByUser: [1], coveredByInstallation: [2] }]);

      expect(await service.findInstallationsOfUser("oauth-code")).toEqual([]);
    });

    it("keeps an installation that covers no repository", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [], coveredByInstallation: [] }]);

      expect(await service.findInstallationsOfUser("oauth-code")).toEqual([
        { installationId: "222", accountLogin: "akash-network", accountType: "Organization" }
      ]);
    });

    it("compares repositories listed past GitHub's first page", async () => {
      const userNextPage = `${API_URL}/user/installations/222/repositories?per_page=100&page=2`;
      const installationNextPage = `${API_URL}/installation/repositories?per_page=100&page=2`;
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [], coveredByInstallation: [] }], {
        "/user/installations/222/repositories?per_page=100": () => repositoryPage([1], userNextPage),
        "/user/installations/222/repositories?per_page=100&page=2": () => repositoryPage([2]),
        "/installation/repositories?per_page=100": () => repositoryPage([2], installationNextPage),
        "/installation/repositories?per_page=100&page=2": () => repositoryPage([1])
      });

      expect((await service.findInstallationsOfUser("oauth-code")).map(({ installationId }) => installationId)).toEqual(["222"]);
    });

    it("keeps an installation covering more repositories than Console reads when the user can read as many as it covers", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [] }], {
        ...endlessInstallationPages(),
        "/user/installations/222/repositories?per_page=1": authorization =>
          authorization === "Bearer user-token" ? jsonResponse({ total_count: 1500, repositories: [] }) : jsonResponse({}, 401),
        "/installation/repositories?per_page=1": authorization =>
          authorization === "Bearer ghs_222" ? jsonResponse({ total_count: 1500, repositories: [] }) : jsonResponse({}, 401)
      });

      expect((await service.findInstallationsOfUser("oauth-code")).map(({ installationId }) => installationId)).toEqual(["222"]);
    });

    it("leaves out an installation covering more repositories than Console reads when the user can read fewer than it covers", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [] }], {
        ...endlessInstallationPages(),
        "/user/installations/222/repositories?per_page=1": () => jsonResponse({ total_count: 1499, repositories: [] }),
        "/installation/repositories?per_page=1": () => jsonResponse({ total_count: 1500, repositories: [] })
      });

      expect(await service.findInstallationsOfUser("oauth-code")).toEqual([]);
    });

    it("leaves out an installation too large to list when its total changes during the check", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      const installationTotals = [1500, 1499];
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [] }], {
        ...endlessInstallationPages(),
        "/user/installations/222/repositories?per_page=1": () => jsonResponse({ total_count: 1500, repositories: [] }),
        "/installation/repositories?per_page=1": () => jsonResponse({ total_count: installationTotals.shift(), repositories: [] })
      });

      expect(await service.findInstallationsOfUser("oauth-code")).toEqual([]);
    });

    it("checks at most five installations at a time", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      const installations = Array.from({ length: 12 }, (_, index) => ({
        id: 100 + index,
        login: `account-${index}`,
        readableByUser: [index],
        coveredByInstallation: [index]
      }));
      const checksInFlight = serveInstallations(fetchMock, installations);

      const found = await service.findInstallationsOfUser("oauth-code");

      expect(found).toHaveLength(12);
      expect(checksInFlight.max()).toBe(5);
    });

    it("returns installations listed past GitHub's first page", async () => {
      const nextPage = `${API_URL}/user/installations?per_page=100&page=2`;
      const { service, fetchMock, requests } = setup({ settings: APP_SETTINGS });
      serveInstallations(
        fetchMock,
        [
          { id: 111, login: "someone-else", type: "User", readableByUser: [1], coveredByInstallation: [1] },
          { id: 222, login: "akash-network", readableByUser: [2], coveredByInstallation: [2] }
        ],
        {
          "/user/installations?per_page=100": () =>
            jsonResponse({ installations: [{ id: 111, account: { login: "someone-else", type: "User" } }] }, 200, {
              link: `<${nextPage}>; rel="next", <${nextPage}>; rel="last"`
            }),
          "/user/installations?per_page=100&page=2": () =>
            jsonResponse({ installations: [{ id: 222, account: { login: "akash-network", type: "Organization" } }] })
        }
      );

      const installations = await service.findInstallationsOfUser("oauth-code");

      expect(installations).toEqual([
        { installationId: "111", accountLogin: "someone-else", accountType: "User" },
        { installationId: "222", accountLogin: "akash-network", accountType: "Organization" }
      ]);
      expect(requests()[2]).toEqual({ url: nextPage, headers: { ...GITHUB_HEADERS, Authorization: "Bearer user-token" }, signal: expect.any(AbortSignal) });
    });

    it("returns no installation when the user reaches none", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ access_token: "user-token" }), jsonResponse({ installations: [] })] });

      expect(await service.findInstallationsOfUser("oauth-code")).toEqual([]);
    });

    it("throws a 400 when GitHub refuses the code", async () => {
      const { service, requests } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ error: "bad_verification_code" })] });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({
        status: 400,
        message: "GitHub did not accept this authorization. Start connecting again.",
        errorCode: "github_authorization_refused"
      });
      expect(requests()).toHaveLength(1);
    });

    it("throws a 400 when the code exchange answers with an error status", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [new Response("Internal Server Error", { status: 500 })] });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({ status: 400, errorCode: "github_authorization_refused" });
    });

    it("throws a 503 when the user's installations cannot be listed", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ access_token: "user-token" }), jsonResponse({}, 500)] });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });

    it("throws a 503 when the repositories the user can read in an installation cannot be listed", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [1] }], {
        "/user/installations/222/repositories?per_page=100": () => jsonResponse({}, 500)
      });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });

    it("throws a 429 when GitHub rate limits listing the repositories an installation covers", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [1] }], {
        "/installation/repositories?per_page=100": () => jsonResponse({}, 403, { "x-ratelimit-remaining": "0" })
      });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({ status: 429, errorCode: "github_rate_limited" });
    });

    it.each([
      { case: "Console is no longer installed on", path: "/app/installations/222/access_tokens", response: () => jsonResponse({ message: "Not Found" }, 404) },
      {
        case: "is suspended",
        path: "/app/installations/222/access_tokens",
        response: () => jsonResponse({ message: "This installation has been suspended" }, 403)
      },
      { case: "GitHub no longer lists for the user", path: "/user/installations/222/repositories?per_page=100", response: () => jsonResponse({}, 404) },
      { case: "refuses the user's listing", path: "/user/installations/222/repositories?per_page=100", response: () => jsonResponse({}, 403) },
      { case: "refuses the installation's listing", path: "/installation/repositories?per_page=100", response: () => jsonResponse({}, 403) }
    ])("leaves out an installation that $case and keeps the others", async ({ path, response }) => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      const installations = [
        { id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [1] },
        { id: 333, login: "ovrclk", readableByUser: [2, 3], coveredByInstallation: [2, 3] }
      ];
      serveInstallations(fetchMock, installations, {
        [path]: authorization => (authorization === "Bearer ghs_333" ? repositoryPage([2, 3]) : response())
      });

      expect((await service.findInstallationsOfUser("oauth-code")).map(({ installationId }) => installationId)).toEqual(["333"]);
    });

    it("throws a 503 when GitHub fails to issue an installation's token", async () => {
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      serveInstallations(fetchMock, [{ id: 222, login: "akash-network", readableByUser: [1], coveredByInstallation: [1] }], {
        "/app/installations/222/access_tokens": () => jsonResponse({}, 500)
      });

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });

    it("throws a 503 without calling GitHub when the GitHub App is not configured", async () => {
      const { service, requests } = setup({});

      await expect(service.findInstallationsOfUser("oauth-code")).rejects.toMatchObject(NOT_CONFIGURED);
      expect(requests()).toEqual([]);
    });

    function endlessInstallationPages() {
      const installationNextPage = `${API_URL}/installation/repositories?per_page=100&page=2`;

      return {
        "/installation/repositories?per_page=100": () => repositoryPage([1], installationNextPage),
        "/installation/repositories?per_page=100&page=2": () => repositoryPage([1], installationNextPage)
      };
    }

    function repositoryPage(ids: number[], nextPage?: string) {
      return jsonResponse(
        { total_count: ids.length, repositories: ids.map(id => ({ id, full_name: `akash-network/repository-${id}`, default_branch: "main", private: true })) },
        200,
        nextPage ? { link: `<${nextPage}>; rel="next"` } : {}
      );
    }

    function serveInstallations(
      fetchMock: ReturnType<typeof setup>["fetchMock"],
      installations: { id: number; login: string; type?: string; readableByUser: number[]; coveredByInstallation: number[] }[],
      overrides: Record<string, (authorization: string | undefined) => Response> = {}
    ) {
      let inFlight = 0;
      let maxInFlight = 0;
      const routes: Record<string, (authorization: string | undefined) => Response> = {
        "/login/oauth/access_token": () => jsonResponse({ access_token: "user-token" }),
        "/user/installations?per_page=100": () =>
          jsonResponse({ installations: installations.map(({ id, login, type = "Organization" }) => ({ id, account: { login, type } })) }),
        "/installation/repositories?per_page=100": authorization => {
          const installation = installations.find(({ id }) => authorization === `Bearer ghs_${id}`);
          return installation ? repositoryPage(installation.coveredByInstallation) : jsonResponse({}, 401);
        },
        ...Object.fromEntries(
          installations.flatMap(({ id, readableByUser }) => [
            [
              `/user/installations/${id}/repositories?per_page=100`,
              (authorization: string | undefined) => (authorization === "Bearer user-token" ? repositoryPage(readableByUser) : jsonResponse({}, 401))
            ],
            [`/app/installations/${id}/access_tokens`, () => jsonResponse({ token: `ghs_${id}` }, 201)]
          ])
        ),
        ...overrides
      };

      fetchMock.mockImplementation(async (url, init) => {
        const { pathname, search } = new URL(String(url));
        const respond = routes[`${pathname}${search}`];
        const isCheck = pathname.startsWith("/user/installations/");

        if (isCheck) maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise(resolve => setTimeout(resolve, 1));
        if (isCheck) inFlight--;

        return respond ? respond((init?.headers as Record<string, string> | undefined)?.Authorization) : jsonResponse({ message: "Not Found" }, 404);
      });

      return { max: () => maxInFlight };
    }
  });

  describe("createInstallationToken", () => {
    it("returns a token limited to reading the named repository", async () => {
      const { service, requests } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ token: "ghs_scoped" }, 201)] });

      const token = await service.createInstallationToken("222", REPOSITORY);

      expect(token).toBe("ghs_scoped");
      expect(requests()).toEqual([
        {
          url: `${API_URL}/app/installations/222/access_tokens`,
          method: "POST",
          headers: { ...GITHUB_HEADERS, Authorization: expect.stringMatching(/^Bearer /), "Content-Type": "application/json" },
          body: { repositories: ["console"], permissions: { contents: "read" } },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("authenticates as the app with a JWT signed by its private key", async () => {
      const { service, requests } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ token: "ghs_scoped" }, 201)] });

      await service.createInstallationToken("222", REPOSITORY);

      const [header, claims, signature] = String(requests()[0].headers.Authorization).replace("Bearer ", "").split(".");
      expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual(expect.objectContaining({ iss: "12345" }));
      expect(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    });

    it("returns a token for the whole installation when no repository is named", async () => {
      const { service, requests } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ token: "ghs_installation" }, 201)] });

      const token = await service.createInstallationToken("222");

      expect(token).toBe("ghs_installation");
      expect(requests()[0].body).toEqual({});
    });

    it("throws a 404 when the installation does not cover the named repository", async () => {
      const { service } = setup({
        settings: APP_SETTINGS,
        responses: [jsonResponse({ message: "There is at least one repository that does not exist" }, 422)]
      });

      await expect(service.createInstallationToken("222", REPOSITORY)).rejects.toMatchObject({
        status: 404,
        message: "The connected GitHub account has not given Console access to this repository.",
        errorCode: "app_repository_not_found"
      });
    });

    it("throws a 503 for a 422 when no repository is named", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({}, 422)] });

      await expect(service.createInstallationToken("222")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });

    it.each([undefined, REPOSITORY])("throws a 404 when Console is no longer installed on the GitHub account, for repository %o", async repository => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ message: "Not Found" }, 404)] });

      await expect(service.createInstallationToken("222", repository)).rejects.toMatchObject({
        status: 404,
        message: "Console is no longer installed on this GitHub account. Connect it again.",
        errorCode: "github_installation_not_found"
      });
    });

    it("throws a 503 naming GitHub's status when GitHub refuses to issue the token", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ message: "Bad credentials" }, 401)] });

      await expect(service.createInstallationToken("222", REPOSITORY)).rejects.toMatchObject({
        status: 503,
        message: "GitHub could not be read right now (it answered with status 401). Try again in a few minutes.",
        errorCode: "github_unavailable"
      });
    });

    it("throws a 503 when the GitHub App is not configured", async () => {
      const { service } = setup({});

      await expect(service.createInstallationToken("222", REPOSITORY)).rejects.toMatchObject(NOT_CONFIGURED);
    });
  });

  describe("listInstallationRepositories", () => {
    it("returns the repositories the installation can read, with a token for the whole installation", async () => {
      const { service, requests } = setup({
        settings: APP_SETTINGS,
        responses: [
          jsonResponse({ token: "ghs_installation" }, 201),
          jsonResponse({
            repositories: [
              { id: 1, full_name: "akash-network/console", default_branch: "main", private: false },
              { id: 2, full_name: "akash-network/secret", default_branch: "develop", private: true }
            ]
          })
        ]
      });

      const repositories = await service.listInstallationRepositories("222");

      expect(repositories).toEqual([
        { id: "1", fullName: "akash-network/console", defaultBranch: "main", isPrivate: false },
        { id: "2", fullName: "akash-network/secret", defaultBranch: "develop", isPrivate: true }
      ]);
      expect(requests()[0].body).toEqual({});
      expect(requests()[1]).toEqual({
        url: `${API_URL}/installation/repositories?per_page=100`,
        headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_installation" },
        signal: expect.any(AbortSignal)
      });
    });
  });

  describe("listInstallationRepositories pagination", () => {
    it("reads every page GitHub links to", async () => {
      const nextPage = `${API_URL}/installation/repositories?per_page=100&page=2`;
      const { service, requests } = setup({
        settings: APP_SETTINGS,
        responses: [
          jsonResponse({ token: "ghs_installation" }, 201),
          jsonResponse({ repositories: [{ id: 1, full_name: "akash-network/console", default_branch: "main", private: false }] }, 200, {
            link: `<${nextPage}>; rel="next"`
          }),
          jsonResponse({ repositories: [{ id: 2, full_name: "akash-network/secret", default_branch: "develop", private: true }] })
        ]
      });

      const repositories = await service.listInstallationRepositories("222");

      expect(repositories.map(({ fullName }) => fullName)).toEqual(["akash-network/console", "akash-network/secret"]);
      expect(requests()[2].url).toBe(nextPage);
    });

    it("stops after ten pages", async () => {
      const nextPage = `${API_URL}/installation/repositories?per_page=100&page=next`;
      const { service, fetchMock } = setup({ settings: APP_SETTINGS });
      fetchMock.mockResolvedValueOnce(jsonResponse({ token: "ghs_installation" }, 201));
      fetchMock.mockImplementation(async () =>
        jsonResponse({ repositories: [{ id: 1, full_name: "akash-network/console", default_branch: "main", private: false }] }, 200, {
          link: `<${nextPage}>; rel="next"`
        })
      );

      const repositories = await service.listInstallationRepositories("222");

      expect(repositories).toHaveLength(10);
      expect(fetchMock).toHaveBeenCalledTimes(11);
    });
  });

  describe("findRepository", () => {
    it("returns the repository read with the given token", async () => {
      const { service, requests } = setup({
        settings: { GITHUB_PAT: "console-pat" },
        responses: [jsonResponse({ id: 42, full_name: "akash-network/console", default_branch: "main", private: true })]
      });

      const repository = await service.findRepository(REPOSITORY, "ghs_token");

      expect(repository).toEqual({ id: "42", fullName: "akash-network/console", defaultBranch: "main", isPrivate: true });
      expect(requests()).toEqual([
        { url: `${API_URL}/repos/akash-network/console`, headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" }, signal: expect.any(AbortSignal) }
      ]);
    });

    it("reads with Console's own token when no token is given", async () => {
      const { service, requests } = setup({
        settings: { GITHUB_PAT: "console-pat" },
        responses: [jsonResponse({ id: 42, full_name: "akash-network/console", default_branch: "main", private: false })]
      });

      await service.findRepository(REPOSITORY);

      expect(requests()[0].headers).toEqual({ ...GITHUB_HEADERS, Authorization: "Bearer console-pat" });
    });

    it("reads again anonymously when GitHub refuses Console's own token, and warns about it", async () => {
      const refused = jsonResponse({ message: "Bad credentials" }, 401);
      const cancelRefusedBody = vi.spyOn(refused.body!, "cancel");
      const { service, requests, logger, createLogger } = setup({
        settings: { GITHUB_PAT: "expired-pat" },
        responses: [refused, jsonResponse({ id: 42, full_name: "heroku/nodejs-getting-started", default_branch: "main", private: false })]
      });

      const repository = await service.findRepository(REPOSITORY);

      expect(cancelRefusedBody).toHaveBeenCalled();

      expect(repository).toEqual({ id: "42", fullName: "heroku/nodejs-getting-started", defaultBranch: "main", isPrivate: false });
      expect(requests().map(({ headers }) => headers)).toEqual([{ ...GITHUB_HEADERS, Authorization: "Bearer expired-pat" }, GITHUB_HEADERS]);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "GITHUB_SHARED_TOKEN_REFUSED" }));
      expect(createLogger).toHaveBeenCalledWith({ context: "GithubService" });
    });

    it("does not read again anonymously when GitHub refuses a token it was given", async () => {
      const { service, fetchMock, logger } = setup({ settings: { GITHUB_PAT: "console-pat" }, responses: [jsonResponse({ message: "Bad credentials" }, 401)] });

      await expect(service.findRepository(REPOSITORY, "ghs_revoked")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("does not read again when an anonymous read is refused", async () => {
      const { service, fetchMock } = setup({ responses: [jsonResponse({ message: "Requires authentication" }, 401)] });

      await expect(service.findRepository(REPOSITORY)).rejects.toMatchObject({ status: 503 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reads anonymously when there is no token at all", async () => {
      const { service, requests } = setup({
        responses: [jsonResponse({ id: 42, full_name: "akash-network/console", default_branch: "main", private: false })]
      });

      await service.findRepository(REPOSITORY);

      expect(requests()[0].headers).toEqual(GITHUB_HEADERS);
    });

    it("returns undefined for a repository GitHub does not know", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.findRepository(REPOSITORY)).toBeUndefined();
    });

    it("throws a 503 when GitHub fails", async () => {
      const { service } = setup({ responses: [jsonResponse({}, 500)] });

      await expect(service.findRepository(REPOSITORY)).rejects.toMatchObject({
        status: 503,
        message: "GitHub could not be read right now (it answered with status 500). Try again in a few minutes."
      });
    });
  });

  describe("listBranches", () => {
    it("returns the branch names", async () => {
      const { service, requests } = setup({ responses: [jsonResponse([{ name: "main" }, { name: "feature/dark-mode" }])] });

      const branches = await service.listBranches(REPOSITORY, "ghs_token");

      expect(branches).toEqual(["main", "feature/dark-mode"]);
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/branches?per_page=100`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("reads every page GitHub links to", async () => {
      const nextPage = `${API_URL}/repos/akash-network/console/branches?per_page=100&page=2`;
      const { service } = setup({
        responses: [jsonResponse([{ name: "main" }], 200, { link: `<${nextPage}>; rel="next"` }), jsonResponse([{ name: "develop" }])]
      });

      expect(await service.listBranches(REPOSITORY)).toEqual(["main", "develop"]);
    });

    it.each([
      [{ "x-ratelimit-remaining": "0" }, 429, "github_rate_limited"],
      [{ "retry-after": "60" }, 429, "github_rate_limited"],
      [{ "x-ratelimit-remaining": "4999" }, 403, "github_access_refused"]
    ])("classifies a 403 with headers %o as status %i", async (headers, status, errorCode) => {
      const { service } = setup({ responses: [jsonResponse({}, 403, headers)] });

      await expect(service.listBranches(REPOSITORY)).rejects.toMatchObject({ status, errorCode });
    });

    it.each([
      [
        403,
        {
          status: 403,
          message: "GitHub refused to let Console read this repository. Its owner may limit which apps and tokens can read it.",
          errorCode: "github_access_refused"
        }
      ],
      [429, { status: 429, message: "GitHub is limiting requests right now. Try again in a few minutes.", errorCode: "github_rate_limited" }],
      [
        404,
        {
          status: 404,
          message: "GitHub found nothing to read at this repository and branch. Check that both exist and have at least one commit.",
          errorCode: "github_content_not_found"
        }
      ],
      [409, { status: 404, errorCode: "github_content_not_found" }],
      [
        500,
        {
          status: 503,
          message: "GitHub could not be read right now (it answered with status 500). Try again in a few minutes.",
          errorCode: "github_unavailable"
        }
      ],
      [502, { status: 503, message: "GitHub could not be read right now (it answered with status 502). Try again in a few minutes." }]
    ])("throws for a GitHub answer with status %i", async (status, error) => {
      const { service } = setup({ responses: [jsonResponse({}, status)] });

      await expect(service.listBranches(REPOSITORY)).rejects.toMatchObject(error);
    });
  });

  describe("findCommit", () => {
    it("returns the head commit of the branch", async () => {
      const { service, requests } = setup({
        responses: [jsonResponse({ sha: "abc123", commit: { message: "Add dark mode", author: { name: "Ada Lovelace" } } })]
      });

      const commit = await service.findCommit(REPOSITORY, "feature/dark-mode", "ghs_token");

      expect(commit).toEqual({ sha: "abc123", message: "Add dark mode", author: "Ada Lovelace" });
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/commits/feature%2Fdark-mode`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("returns a null author when GitHub has none", async () => {
      const { service } = setup({ responses: [jsonResponse({ sha: "abc123", commit: { message: "Add dark mode", author: null } })] });

      expect(await service.findCommit(REPOSITORY, "main")).toEqual({ sha: "abc123", message: "Add dark mode", author: null });
    });

    it("returns undefined for a branch GitHub does not know", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "No commit found" }, 404)] });

      expect(await service.findCommit(REPOSITORY, "main")).toBeUndefined();
    });
  });

  describe("listFiles", () => {
    it("returns the names of the files at the top of the repository, leaving out directories and links", async () => {
      const { service, requests } = setup({
        responses: [
          jsonResponse([
            { name: "package.json", type: "file" },
            { name: "src", type: "dir" },
            { name: "latest", type: "symlink" },
            { name: "Dockerfile", type: "file" }
          ])
        ]
      });

      const files = await service.listFiles(REPOSITORY, null, "feature/dark-mode", "ghs_token");

      expect(files).toEqual(["package.json", "Dockerfile"]);
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/contents?ref=feature%2Fdark-mode`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("lists a directory of the repository, encoding each of its folders on its own", async () => {
      const { service, requests } = setup({ responses: [jsonResponse([{ name: "package.json", type: "file" }])] });

      const files = await service.listFiles(REPOSITORY, "apps/my web#1", "main");

      expect(files).toEqual(["package.json"]);
      expect(requests()).toEqual([expect.objectContaining({ url: `${API_URL}/repos/akash-network/console/contents/apps/my%20web%231?ref=main` })]);
    });

    it("throws a 404 when the repository root cannot be read", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      await expect(service.listFiles(REPOSITORY, null, "main")).rejects.toMatchObject({ status: 404, errorCode: "github_content_not_found" });
    });

    it("returns undefined for a missing directory", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.listFiles(REPOSITORY, "apps/web", "main")).toBeUndefined();
    });

    it("returns undefined for a path that names a file", async () => {
      const { service } = setup({ responses: [jsonResponse({ name: "web", type: "file", content: "" })] });

      expect(await service.listFiles(REPOSITORY, "apps/web", "main")).toBeUndefined();
    });

    it("throws a 503 when GitHub fails", async () => {
      const { service } = setup({ responses: [jsonResponse({}, 500)] });

      await expect(service.listFiles(REPOSITORY, "apps/web", "main")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });
  });

  describe("readFile", () => {
    it("returns the raw content of the file at the branch", async () => {
      const { service, requests } = setup({ responses: [new Response('{"name":"web"}')] });

      const content = await service.readFile(REPOSITORY, "apps/web/package.json", "feature/dark-mode", "ghs_token");

      expect(content).toBe('{"name":"web"}');
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/contents/apps/web/package.json?ref=feature%2Fdark-mode`,
          headers: { ...GITHUB_HEADERS, Accept: "application/vnd.github.raw+json", Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("returns undefined for a missing file", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });

    it("throws a 503 when GitHub fails", async () => {
      const { service } = setup({ responses: [jsonResponse({}, 500)] });

      await expect(service.readFile(REPOSITORY, "package.json", "main")).rejects.toMatchObject({ status: 503, errorCode: "github_unavailable" });
    });

    it("returns the content when GitHub announces exactly the size bound", async () => {
      const { service } = setup({ responses: [new Response("small", { headers: { "content-length": String(MAX_REPOSITORY_FILE_BYTES) } })] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBe("small");
    });

    it("returns undefined without reading when GitHub announces more than the size bound", async () => {
      const { service } = setup({ responses: [new Response("small", { headers: { "content-length": String(MAX_REPOSITORY_FILE_BYTES + 1) } })] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });

    it("returns a file of exactly the size bound", async () => {
      const content = "a".repeat(MAX_REPOSITORY_FILE_BYTES);
      const { service } = setup({ responses: [new Response(content)] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBe(content);
    });

    it("returns undefined for a file one byte over the size bound", async () => {
      const { service } = setup({ responses: [new Response("a".repeat(MAX_REPOSITORY_FILE_BYTES + 1))] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });

    it("returns undefined for an oversized file sent without a length", async () => {
      const oversized = new TextEncoder().encode("a".repeat(MAX_REPOSITORY_FILE_BYTES + 1));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(oversized);
          controller.close();
        }
      });
      const { service } = setup({ responses: [new Response(body)] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });

    it("returns undefined for a file over the size bound in bytes though not in characters", async () => {
      const { service } = setup({ responses: [new Response("é".repeat(MAX_REPOSITORY_FILE_BYTES / 2 + 1))] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });
  });

  describe("when a read names no token", () => {
    const REPOSITORY_PAYLOAD = { id: 42, full_name: "akash-network/console", default_branch: "main", private: false };

    it("answers a repeated read from memory without asking GitHub or charging the budget again", async () => {
      const { service, fetchMock, sharedTokenBudget } = setup({ settings: { GITHUB_PAT: "console-pat" }, responses: [jsonResponse(REPOSITORY_PAYLOAD)] });

      const first = await service.findRepository(REPOSITORY);
      const second = await service.findRepository(REPOSITORY);

      expect(second).toEqual(first);
      expect(second).toEqual({ id: "42", fullName: "akash-network/console", defaultBranch: "main", isPrivate: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sharedTokenBudget.charge).toHaveBeenCalledTimes(1);
    });

    it("answers a repeated read of a missing file from memory", async () => {
      const { service, fetchMock } = setup({ settings: { GITHUB_PAT: "console-pat" }, responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the headers GitHub sent with a read it answers from memory", async () => {
      const { service, fetchMock } = setup({
        responses: [
          jsonResponse([{ name: "main" }], 200, { link: `<${API_URL}/repos/akash-network/console/branches?page=2>; rel="next"` }),
          jsonResponse([{ name: "dev" }])
        ]
      });

      expect(await service.listBranches(REPOSITORY)).toEqual(["main", "dev"]);
      expect(await service.listBranches(REPOSITORY)).toEqual(["main", "dev"]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("caches anonymous reads too when there is no shared token, without charging the budget", async () => {
      const { service, fetchMock, sharedTokenBudget } = setup({ responses: [jsonResponse(REPOSITORY_PAYLOAD)] });

      await service.findRepository(REPOSITORY);
      await service.findRepository(REPOSITORY);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sharedTokenBudget.charge).not.toHaveBeenCalled();
    });

    it("keeps the raw read of a path apart from its JSON read", async () => {
      const { service, fetchMock } = setup({ responses: [new Response('{"name":"web"}'), jsonResponse({ name: "package.json", type: "file" })] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBe('{"name":"web"}');
      expect(await service.listFiles(REPOSITORY, "package.json", "main")).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([403, 429, 500])("asks GitHub again after it answered %d", async status => {
      const { service, fetchMock } = setup({ responses: [jsonResponse({}, status), jsonResponse(REPOSITORY_PAYLOAD)] });

      await expect(service.findRepository(REPOSITORY)).rejects.toMatchObject({ status: expect.any(Number) });
      expect(await service.findRepository(REPOSITORY)).toMatchObject({ id: "42" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("asks GitHub again once the cached read is older than the configured time", async () => {
      const { service, fetchMock } = setup({
        settings: { GIT_DEPLOYMENTS_GITHUB_PAT_CACHE_TTL_SECONDS: "60" },
        responses: [jsonResponse(REPOSITORY_PAYLOAD), jsonResponse(REPOSITORY_PAYLOAD), jsonResponse(REPOSITORY_PAYLOAD)]
      });
      const startedAt = performance.now();
      const now = vi.spyOn(performance, "now");
      onTestFinished(() => now.mockRestore());

      now.mockReturnValue(startedAt);
      await service.findRepository(REPOSITORY);
      now.mockReturnValue(startedAt + 59_000);
      await letCachedClockTick();
      await service.findRepository(REPOSITORY);
      now.mockReturnValue(startedAt + 61_000);
      await letCachedClockTick();
      await service.findRepository(REPOSITORY);

      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("asks GitHub every time for a read made with a token, without charging the budget", async () => {
      const { service, fetchMock, sharedTokenBudget } = setup({
        settings: { GITHUB_PAT: "console-pat" },
        responses: [jsonResponse(REPOSITORY_PAYLOAD), jsonResponse(REPOSITORY_PAYLOAD)]
      });

      await service.findRepository(REPOSITORY, "ghs_token");
      await service.findRepository(REPOSITORY, "ghs_token");

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sharedTokenBudget.charge).not.toHaveBeenCalled();
    });

    it("does not answer a tokenless read from a read made with a token", async () => {
      const { service, fetchMock } = setup({
        responses: [jsonResponse({ ...REPOSITORY_PAYLOAD, private: true }), jsonResponse({ message: "Not Found" }, 404)]
      });

      await service.findRepository(REPOSITORY, "ghs_token");

      expect(await service.findRepository(REPOSITORY)).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("refuses without asking GitHub when the budget is spent", async () => {
      const { service, fetchMock, sharedTokenBudget } = setup({ settings: { GITHUB_PAT: "console-pat" } });
      const refusal = createError(429, "Too many GitHub reads", { errorCode: "github_budget_exceeded" });
      sharedTokenBudget.charge.mockImplementation(() => {
        throw refusal;
      });

      await expect(service.findRepository(REPOSITORY)).rejects.toBe(refusal);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("charges the budget once for a read retried anonymously", async () => {
      const { service, sharedTokenBudget } = setup({
        settings: { GITHUB_PAT: "expired-pat" },
        responses: [jsonResponse({ message: "Bad credentials" }, 401), jsonResponse(REPOSITORY_PAYLOAD)]
      });

      await service.findRepository(REPOSITORY);

      expect(sharedTokenBudget.charge).toHaveBeenCalledTimes(1);
    });

    it("asks GitHub again for a read too large to keep, still returning it whole", async () => {
      const entries = Array.from({ length: 4_000 }, (_, index) => ({ name: `${"f".repeat(300)}-${index}`, type: "file" }));
      const { service, fetchMock } = setup({ responses: [chunkedResponse(JSON.stringify(entries)), chunkedResponse(JSON.stringify(entries))] });

      const first = await service.listFiles(REPOSITORY, null, "main");
      const second = await service.listFiles(REPOSITORY, null, "main");

      expect(first).toEqual(entries.map(({ name }) => name));
      expect(second).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("keeps a read of exactly the cached size bound", async () => {
      const { service, fetchMock } = setup({ responses: [chunkedResponse("a".repeat(1024 * 1024))] });

      expect(await service.readFile(REPOSITORY, "model.bin", "main")).toBeUndefined();
      expect(await service.readFile(REPOSITORY, "model.bin", "main")).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the headers of a read too large to keep, so a long branch list still follows its next page", async () => {
      const longNames = Array.from({ length: 4_000 }, (_, index) => ({ name: `${"b".repeat(300)}-${index}` }));
      const nextPage = `<${API_URL}/repos/akash-network/console/branches?page=2>; rel="next"`;
      const { service } = setup({ responses: [chunkedResponse(JSON.stringify(longNames), { headers: { link: nextPage } }), jsonResponse([{ name: "main" }])] });

      const branches = await service.listBranches(REPOSITORY);

      expect(branches).toHaveLength(4_001);
      expect(branches.at(-1)).toBe("main");
    });

    it("stops reading a file too large to keep once the caller has read enough", async () => {
      const cancel = vi.fn();
      const { service } = setup({ responses: [chunkedResponse("a".repeat(4 * 1024 * 1024), { cancel })] });

      expect(await service.readFile(REPOSITORY, "model.bin", "main")).toBeUndefined();
      expect(cancel).toHaveBeenCalled();
    });

    it("returns an empty read GitHub sent without a body", async () => {
      const { service, fetchMock } = setup({ responses: [new Response(null, { status: 200 }), new Response(null, { status: 200 })] });

      expect(await service.readFile(REPOSITORY, "empty.txt", "main")).toBe("");
      expect(await service.readFile(REPOSITORY, "empty.txt", "main")).toBe("");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  async function letCachedClockTick() {
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  function chunkedResponse(text: string, { cancel, headers }: { cancel?: () => void; headers?: Record<string, string> } = {}) {
    const bytes = new TextEncoder().encode(text);
    const chunkBytes = 64 * 1024;
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) return controller.close();
        controller.enqueue(bytes.subarray(offset, offset + chunkBytes));
        offset += chunkBytes;
      },
      cancel
    });

    return new Response(body, { headers });
  }

  function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }

  function setup(input: { settings?: Record<string, string | undefined>; responses?: Response[] }) {
    const config = envSchema.parse({ GITHUB_API_URL: API_URL, GITHUB_WEB_URL: WEB_URL, ...input.settings });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    input.responses?.forEach(response => fetchMock.mockResolvedValueOnce(response));
    onTestFinished(() => fetchMock.mockRestore());
    const requests = () =>
      fetchMock.mock.calls.map(([url, { body, headers, ...init } = {}]) => ({
        url: String(url),
        ...init,
        headers: headers as Record<string, string>,
        ...(body !== undefined && { body: JSON.parse(String(body)) })
      }));
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const sharedTokenBudget = mock<GithubSharedTokenBudget>();
    const service = new GithubService(config, createLogger, sharedTokenBudget);

    return { service, fetchMock, requests, logger, createLogger, sharedTokenBudget };
  }
});
