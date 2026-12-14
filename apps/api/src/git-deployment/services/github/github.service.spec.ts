import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { envSchema } from "@src/git-deployment/config/env.config";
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

  describe("cloneUrl", () => {
    it("returns the repository's Git URL on GitHub", () => {
      const { service } = setup({});

      expect(service.cloneUrl(REPOSITORY)).toBe(`${WEB_URL}/akash-network/console.git`);
    });
  });

  describe("findInstallationOfUser", () => {
    it("returns the installation the user can reach, exchanging the code for a user token first", async () => {
      const { service, requests } = setup({
        settings: { ...APP_SETTINGS, GITHUB_PAT: "console-pat" },
        responses: [
          jsonResponse({ access_token: "user-token" }),
          jsonResponse({
            installations: [
              { id: 111, account: { login: "someone-else", type: "User" } },
              { id: 222, account: { login: "akash-network", type: "Organization" } }
            ]
          })
        ]
      });

      const installation = await service.findInstallationOfUser("oauth-code", "222");

      expect(installation).toEqual({ installationId: "222", accountLogin: "akash-network", accountType: "Organization" });
      expect(requests()).toEqual([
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

    it("finds an installation listed past GitHub's first page", async () => {
      const nextPage = `${API_URL}/user/installations?per_page=100&page=2`;
      const { service, requests } = setup({
        settings: APP_SETTINGS,
        responses: [
          jsonResponse({ access_token: "user-token" }),
          jsonResponse({ installations: [{ id: 111, account: { login: "someone-else", type: "User" } }] }, 200, {
            link: `<${nextPage}>; rel="next", <${nextPage}>; rel="last"`
          }),
          jsonResponse({ installations: [{ id: 222, account: { login: "akash-network", type: "Organization" } }] })
        ]
      });

      const installation = await service.findInstallationOfUser("oauth-code", "222");

      expect(installation).toEqual({ installationId: "222", accountLogin: "akash-network", accountType: "Organization" });
      expect(requests()[2]).toEqual({ url: nextPage, headers: { ...GITHUB_HEADERS, Authorization: "Bearer user-token" }, signal: expect.any(AbortSignal) });
    });

    it("returns undefined when the user cannot reach the installation", async () => {
      const { service } = setup({
        settings: APP_SETTINGS,
        responses: [
          jsonResponse({ access_token: "user-token" }),
          jsonResponse({ installations: [{ id: 111, account: { login: "someone-else", type: "User" } }] })
        ]
      });

      expect(await service.findInstallationOfUser("oauth-code", "222")).toBeUndefined();
    });

    it("throws a 400 when GitHub refuses the code", async () => {
      const { service, requests } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ error: "bad_verification_code" })] });

      await expect(service.findInstallationOfUser("oauth-code", "222")).rejects.toMatchObject({
        status: 400,
        message: "GitHub did not accept this authorization. Start connecting again.",
        errorCode: "github_authorization_refused"
      });
      expect(requests()).toHaveLength(1);
    });

    it("throws a 400 when the code exchange answers with an error status", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [new Response("Internal Server Error", { status: 500 })] });

      await expect(service.findInstallationOfUser("oauth-code", "222")).rejects.toMatchObject({ status: 400, errorCode: "github_authorization_refused" });
    });

    it("throws a 502 when the user's installations cannot be listed", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ access_token: "user-token" }), jsonResponse({}, 500)] });

      await expect(service.findInstallationOfUser("oauth-code", "222")).rejects.toMatchObject({ status: 502, errorCode: "github_unavailable" });
    });

    it("throws a 503 without calling GitHub when the GitHub App is not configured", async () => {
      const { service, requests } = setup({});

      await expect(service.findInstallationOfUser("oauth-code", "222")).rejects.toMatchObject(NOT_CONFIGURED);
      expect(requests()).toEqual([]);
    });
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

    it("throws a 502 for a 422 when no repository is named", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({}, 422)] });

      await expect(service.createInstallationToken("222")).rejects.toMatchObject({ status: 502, errorCode: "github_unavailable" });
    });

    it("throws a 502 when GitHub refuses to issue the token", async () => {
      const { service } = setup({ settings: APP_SETTINGS, responses: [jsonResponse({ message: "Not Found" }, 404)] });

      await expect(service.createInstallationToken("222", REPOSITORY)).rejects.toMatchObject({
        status: 502,
        message: "GitHub answered with status 404",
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

  describe("findRepositorySizeKb", () => {
    it("returns the size GitHub reports for the repository, read with the given token", async () => {
      const { service, requests } = setup({
        responses: [jsonResponse({ id: 42, full_name: "akash-network/console", default_branch: "main", private: true, size: 734_512 })]
      });

      expect(await service.findRepositorySizeKb(REPOSITORY, "ghs_token")).toBe(734_512);
      expect(requests()).toEqual([
        { url: `${API_URL}/repos/akash-network/console`, headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" }, signal: expect.any(AbortSignal) }
      ]);
    });

    it("returns undefined for a repository GitHub does not know", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.findRepositorySizeKb(REPOSITORY)).toBeUndefined();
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

      await expect(service.findRepository(REPOSITORY, "ghs_revoked")).rejects.toMatchObject({ status: 502, message: "GitHub answered with status 401" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("does not read again when an anonymous read is refused", async () => {
      const { service, fetchMock } = setup({ responses: [jsonResponse({ message: "Requires authentication" }, 401)] });

      await expect(service.findRepository(REPOSITORY)).rejects.toMatchObject({ status: 502 });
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

    it("throws a 502 when GitHub fails", async () => {
      const { service } = setup({ responses: [jsonResponse({}, 500)] });

      await expect(service.findRepository(REPOSITORY)).rejects.toMatchObject({ status: 502, message: "GitHub answered with status 500" });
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
      [{ "x-ratelimit-remaining": "4999" }, 502, "github_unavailable"]
    ])("classifies a 403 with headers %o as status %i", async (headers, status, errorCode) => {
      const { service } = setup({ responses: [jsonResponse({}, 403, headers)] });

      await expect(service.listBranches(REPOSITORY)).rejects.toMatchObject({ status, errorCode });
    });

    it.each([
      [403, { status: 502, message: "GitHub answered with status 403", errorCode: "github_unavailable" }],
      [429, { status: 429, message: "GitHub is limiting requests right now. Try again in a few minutes.", errorCode: "github_rate_limited" }],
      [404, { status: 502, message: "GitHub answered with status 404", errorCode: "github_unavailable" }],
      [500, { status: 502, message: "GitHub answered with status 500", errorCode: "github_unavailable" }]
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

  describe("listRootFiles", () => {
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

      const files = await service.listRootFiles(REPOSITORY, "feature/dark-mode", "ghs_token");

      expect(files).toEqual(["package.json", "Dockerfile"]);
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/contents?ref=feature%2Fdark-mode`,
          headers: { ...GITHUB_HEADERS, Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });
  });

  describe("readFile", () => {
    it("returns the raw content of the file at the branch", async () => {
      const { service, requests } = setup({ responses: [new Response('{"name":"web"}')] });

      const content = await service.readFile(REPOSITORY, "apps/web/package.json", "feature/dark-mode", "ghs_token");

      expect(content).toBe('{"name":"web"}');
      expect(requests()).toEqual([
        {
          url: `${API_URL}/repos/akash-network/console/contents/apps%2Fweb%2Fpackage.json?ref=feature%2Fdark-mode`,
          headers: { ...GITHUB_HEADERS, Accept: "application/vnd.github.raw+json", Authorization: "Bearer ghs_token" },
          signal: expect.any(AbortSignal)
        }
      ]);
    });

    it("returns undefined for a missing file", async () => {
      const { service } = setup({ responses: [jsonResponse({ message: "Not Found" }, 404)] });

      expect(await service.readFile(REPOSITORY, "package.json", "main")).toBeUndefined();
    });

    it("throws a 502 when GitHub fails", async () => {
      const { service } = setup({ responses: [jsonResponse({}, 500)] });

      await expect(service.readFile(REPOSITORY, "package.json", "main")).rejects.toMatchObject({ status: 502, message: "GitHub answered with status 500" });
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
    const service = new GithubService(config, createLogger);

    return { service, fetchMock, requests, logger, createLogger };
  }
});
