import { PromisePool } from "@supercharge/promise-pool";
import createError, { isHttpError } from "http-errors";
import { LRUCache } from "lru-cache";
import { inject, singleton } from "tsyringe";

import { cacheRegistry } from "@src/caching/cache-registry";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { signGithubAppJwt } from "@src/git-deployment/lib/github-app-jwt/github-app-jwt";
import type { RepositoryReference } from "@src/git-deployment/lib/repository-reference/repository-reference";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import { GithubSharedTokenBudget } from "@src/git-deployment/services/github-shared-token-budget/github-shared-token-budget.service";

const REQUEST_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_CONCURRENT_INSTALLATION_CHECKS = 5;
/** Bounds what Console reads from a repository it knows nothing about. */
export const MAX_REPOSITORY_FILE_BYTES = 256 * 1024;
/** Cloudflare replaces the body of an origin 502 or 504 with its own page, which would hide the reason from the user. */
const GITHUB_FAILURE_STATUS = 503;
const MAX_CACHED_READS = 2_000;
const MAX_CACHED_READS_BYTES = 32 * 1024 * 1024;
/** Above the largest file Console reads, so a directory listing of a few hundred entries still fits. */
const MAX_CACHED_READ_BYTES = 1024 * 1024;
const CACHED_READ_HEADER_BYTES = 2048;
const CACHEABLE_STATUSES: ReadonlySet<number> = new Set([200, 404]);

export type GithubRepository = { id: string; fullName: string; defaultBranch: string; isPrivate: boolean };
export type GithubCommit = { sha: string; message: string; author: string | null };
export type GithubAccountInstallation = { installationId: string; accountLogin: string; accountType: string };

type GithubAppCredentials = {
  appId: string;
  slug: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
};

type RepositoryPayload = { id: number; full_name: string; default_branch: string; private: boolean };
type InstallationPayload = { id: number; account: { login: string; type: string } };
type CachedRead = { status: number; headers: [string, string][]; body: Uint8Array };
type BoundedRead = { body: Uint8Array } | { unread: Response };

/** Every call Console makes to GitHub, so another Git provider can later stand behind the same shape. */
@singleton()
export class GithubService {
  readonly #logger: ReturnType<CreateLogger>;
  readonly #sharedReads: LRUCache<string, CachedRead>;

  constructor(
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger,
    private readonly sharedTokenBudget: GithubSharedTokenBudget
  ) {
    this.#logger = createLogger({ context: GithubService.name });
    this.#sharedReads = new LRUCache<string, CachedRead>({
      max: MAX_CACHED_READS,
      maxSize: MAX_CACHED_READS_BYTES,
      sizeCalculation: ({ body }) => body.byteLength + CACHED_READ_HEADER_BYTES,
      ttl: config.GIT_DEPLOYMENTS_GITHUB_PAT_CACHE_TTL_SECONDS * 1000
    });
    cacheRegistry.register("GithubService#sharedReads", this.#sharedReads);
  }

  /** Undefined until every GitHub App setting is present, so a half-configured environment offers public repositories only. */
  get app(): GithubAppCredentials | undefined {
    const {
      GITHUB_APP_ID: appId,
      GITHUB_APP_SLUG: slug,
      GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_APP_CLIENT_ID: clientId,
      GITHUB_APP_CLIENT_SECRET: clientSecret,
      GITHUB_APP_WEBHOOK_SECRET: webhookSecret
    } = this.config;

    if (!appId || !slug || !privateKey || !clientId || !clientSecret || !webhookSecret) return undefined;

    return { appId, slug, privateKey, clientId, clientSecret, webhookSecret };
  }

  installUrl(state: string): string {
    const url = new URL(`/apps/${this.#requireApp().slug}/installations/new`, this.config.GITHUB_WEB_URL);
    url.searchParams.set("state", state);

    return url.toString();
  }

  /** GitHub always sends the browser back from this screen, unlike the install screen, which stays put for an account that already has the app. */
  authorizeUrl(state: string): string {
    const url = new URL("/login/oauth/authorize", this.config.GITHUB_WEB_URL);
    url.searchParams.set("client_id", this.#requireApp().clientId);
    url.searchParams.set("state", state);

    return url.toString();
  }

  cloneUrl({ owner, name }: RepositoryReference): string {
    return new URL(`/${owner}/${name}.git`, this.config.GITHUB_WEB_URL).toString();
  }

  /** GitHub lists an installation to anyone who can read one of its repositories, so only those whose every repository the user can read are kept; Console keeps no GitHub token. */
  async findInstallationsOfUser(code: string): Promise<GithubAccountInstallation[]> {
    const { clientId, clientSecret } = this.#requireApp();
    const response = await fetch(new URL("/login/oauth/access_token", this.config.GITHUB_WEB_URL), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const { access_token: userToken } = (response.ok ? await response.json() : {}) as { access_token?: string };

    if (!userToken) throw createError(400, "GitHub did not accept this authorization. Start connecting again.", { errorCode: "github_authorization_refused" });

    const installations = await this.#getAllPages<{ installations: InstallationPayload[] }, InstallationPayload>(
      `/user/installations?per_page=${PAGE_SIZE}`,
      userToken,
      page => page.installations
    );
    const { results: readsEveryRepository } = await PromisePool.withConcurrency(MAX_CONCURRENT_INSTALLATION_CHECKS)
      .for(installations)
      .useCorrespondingResults()
      .handleError(async error => {
        throw error;
      })
      .process(async ({ id }) => await this.#canReadEveryRepositoryOf(String(id), userToken));

    return installations.filter((_, index) => readsEveryRepository[index] === true).map(toAccountInstallation);
  }

  /** Limited to one repository and to reading its contents when a repository is named, and always expires within an hour. */
  async createInstallationToken(installationId: string, repository?: RepositoryReference): Promise<string> {
    const { appId, privateKey } = this.#requireApp();
    const response = await fetch(new URL(`/app/installations/${encodeURIComponent(installationId)}/access_tokens`, this.config.GITHUB_API_URL), {
      method: "POST",
      headers: { ...githubHeaders(signGithubAppJwt({ appId, privateKey, now: Date.now() })), "Content-Type": "application/json" },
      body: JSON.stringify(repository ? { repositories: [repository.name], permissions: { contents: "read" } } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (repository && response.status === 422) {
      throw createError(404, "The connected GitHub account has not given Console access to this repository.", { errorCode: "app_repository_not_found" });
    }
    if (response.status === 404) {
      throw createError(404, "Console is no longer installed on this GitHub account. Connect it again.", { errorCode: "github_installation_not_found" });
    }
    if (!response.ok) throw githubError(response);

    return ((await response.json()) as { token: string }).token;
  }

  async listInstallationRepositories(installationId: string): Promise<GithubRepository[]> {
    const token = await this.createInstallationToken(installationId);
    const repositories = await this.#getAllPages<{ repositories: RepositoryPayload[] }, RepositoryPayload>(
      `/installation/repositories?per_page=${PAGE_SIZE}`,
      token,
      page => page.repositories
    );

    return repositories.map(toRepository);
  }

  async findRepository(reference: RepositoryReference, token?: string): Promise<GithubRepository | undefined> {
    const repository = await this.#find<RepositoryPayload>(pathOf(reference), token);

    return repository && toRepository(repository);
  }

  async listBranches(reference: RepositoryReference, token?: string): Promise<string[]> {
    const branches = await this.#getAllPages<{ name: string }[], { name: string }>(`${pathOf(reference)}/branches?per_page=${PAGE_SIZE}`, token, page => page);

    return branches.map(({ name }) => name);
  }

  async findCommit(reference: RepositoryReference, branch: string, token?: string): Promise<GithubCommit | undefined> {
    const commit = await this.#find<{ sha: string; commit: { message: string; author: { name: string } | null } }>(
      `${pathOf(reference)}/commits/${encodeURIComponent(branch)}`,
      token
    );

    return commit && { sha: commit.sha, message: commit.commit.message, author: commit.commit.author?.name ?? null };
  }

  /** Names of the files directly in one directory, the root when none is named, which is all detection looks at. Undefined when a named directory is not there. */
  async listFiles(reference: RepositoryReference, directory: string | null, branch: string, token?: string): Promise<string[] | undefined> {
    const path = `${contentsPathOf(reference, directory)}?ref=${encodeURIComponent(branch)}`;
    const entries = directory ? await this.#find<unknown>(path, token) : await this.#get<unknown>(path, token);

    if (!Array.isArray(entries)) return undefined;

    return (entries as { name: string; type: string }[]).filter(({ type }) => type === "file").map(({ name }) => name);
  }

  /** Undefined for a missing file and for one over the size bound, which detection treats the same way. */
  async readFile(reference: RepositoryReference, path: string, branch: string, token?: string): Promise<string | undefined> {
    const response = await this.#request(`${contentsPathOf(reference, path)}?ref=${encodeURIComponent(branch)}`, token, {
      Accept: "application/vnd.github.raw+json"
    });

    if (response.status === 404) return undefined;
    if (!response.ok) throw githubError(response);
    if (Number(response.headers.get("content-length") ?? 0) > MAX_REPOSITORY_FILE_BYTES) return undefined;

    return await readBoundedText(response, MAX_REPOSITORY_FILE_BYTES);
  }

  #requireApp(): GithubAppCredentials {
    const app = this.app;

    if (!app) throw createError(503, "GitHub is not connected to this Console environment", { errorCode: "github_app_not_configured" });

    return app;
  }

  /** The user's list is read first, so a repository joining or leaving the installation mid-check can only lead to a refusal. */
  async #canReadEveryRepositoryOf(installationId: string, userToken: string): Promise<boolean> {
    try {
      const readableByUser = new Set(
        await this.#getAllPages(`/user/installations/${encodeURIComponent(installationId)}/repositories?per_page=${PAGE_SIZE}`, userToken, repositoryIdsOf)
      );
      const installationToken = await this.createInstallationToken(installationId);
      const coveredByInstallation = await this.#readPages(`/installation/repositories?per_page=${PAGE_SIZE}`, installationToken, repositoryIdsOf);

      if (!coveredByInstallation.isComplete) return await this.#hasAsManyReadableAsCoveredRepositories(installationId, userToken, installationToken);

      return coveredByInstallation.items.every(id => readableByUser.has(id));
    } catch (error) {
      if (isUnusableInstallation(error)) return false;

      throw error;
    }
  }

  /** The user's list is a subset of the installation's, so equal totals mean the same repositories; the installation is counted on both sides of the user so a change mid-check refuses. */
  async #hasAsManyReadableAsCoveredRepositories(installationId: string, userToken: string, installationToken: string): Promise<boolean> {
    const coveredBefore = await this.#countRepositories("/installation/repositories?per_page=1", installationToken);
    const readableByUser = await this.#countRepositories(`/user/installations/${encodeURIComponent(installationId)}/repositories?per_page=1`, userToken);
    const coveredAfter = await this.#countRepositories("/installation/repositories?per_page=1", installationToken);

    return coveredBefore === readableByUser && readableByUser === coveredAfter;
  }

  async #countRepositories(path: string, token: string): Promise<number> {
    return (await this.#get<{ total_count: number }>(path, token)).total_count;
  }

  async #get<T>(path: string, token?: string): Promise<T> {
    const response = await this.#request(path, token);

    if (!response.ok) throw githubError(response);

    return (await response.json()) as T;
  }

  /** Follows GitHub's `next` links up to a bound, so a long list is read whole rather than cut at its first page. */
  async #getAllPages<Page, Item>(path: string, token: string | undefined, itemsOf: (page: Page) => Item[]): Promise<Item[]> {
    return (await this.#readPages(path, token, itemsOf)).items;
  }

  async #readPages<Page, Item>(path: string, token: string | undefined, itemsOf: (page: Page) => Item[]): Promise<{ items: Item[]; isComplete: boolean }> {
    const items: Item[] = [];
    let url: string | undefined = `${this.config.GITHUB_API_URL}${path}`;

    for (let pagesRead = 0; url && pagesRead < MAX_PAGES; pagesRead++) {
      const response = await this.#requestUrl(url, token);

      if (!response.ok) throw githubError(response);

      items.push(...itemsOf((await response.json()) as Page));
      url = nextPageUrlOf(response);
    }

    return { items, isComplete: !url };
  }

  async #find<T>(path: string, token?: string): Promise<T | undefined> {
    const response = await this.#request(path, token);

    if (response.status === 404) return undefined;
    if (!response.ok) throw githubError(response);

    return (await response.json()) as T;
  }

  async #request(path: string, token?: string, headers: Record<string, string> = {}): Promise<Response> {
    return await this.#requestUrl(`${this.config.GITHUB_API_URL}${path}`, token, headers);
  }

  /** A read made for no installation spends a rate limit every organization shares, so it is answered from memory when the same read was made moments ago. */
  async #requestUrl(url: string, token?: string, headers: Record<string, string> = {}): Promise<Response> {
    if (token) return await this.#fetch(url, token, headers);

    const cacheKey = `${headers.Accept ?? ""} ${url}`;
    const cached = this.#sharedReads.get(cacheKey);

    if (cached) return responseOf(cached);

    return await this.#cacheRead(cacheKey, await this.#requestShared(url, headers));
  }

  /** Console's own token only lifts GitHub's anonymous rate limit: callers still refuse private repositories. */
  async #requestShared(url: string, headers: Record<string, string>): Promise<Response> {
    const sharedToken = this.config.GITHUB_PAT;

    if (!sharedToken) return await this.#fetch(url, undefined, headers);

    this.sharedTokenBudget.charge();
    const response = await this.#fetch(url, sharedToken, headers);

    if (response.status !== 401) return response;

    this.#logger.warn({ event: "GITHUB_SHARED_TOKEN_REFUSED", reason: "GitHub answered 401 to GITHUB_PAT, so the read was retried anonymously" });
    await response.body?.cancel();

    return await this.#fetch(url, undefined, headers);
  }

  async #cacheRead(cacheKey: string, response: Response): Promise<Response> {
    if (!CACHEABLE_STATUSES.has(response.status)) return response;

    const bounded = await readUpTo(response, MAX_CACHED_READ_BYTES);

    if ("unread" in bounded) return bounded.unread;

    const read: CachedRead = { status: response.status, headers: [...response.headers], body: bounded.body };
    this.#sharedReads.set(cacheKey, read);

    return responseOf(read);
  }

  async #fetch(url: string, token: string | undefined, headers: Record<string, string>): Promise<Response> {
    return await fetch(url, {
      headers: { ...githubHeaders(token), ...headers },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  }
}

function githubHeaders(token?: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "akash-console",
    ...(token && { Authorization: `Bearer ${token}` })
  };
}

function pathOf({ owner, name }: RepositoryReference): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** Each segment is encoded on its own, since GitHub reads an encoded slash as part of a name. */
function contentsPathOf(reference: RepositoryReference, path: string | null): string {
  const segments = path ? path.split("/").map(encodeURIComponent) : [];

  return [`${pathOf(reference)}/contents`, ...segments].join("/");
}

function toRepository(repository: RepositoryPayload): GithubRepository {
  return { id: String(repository.id), fullName: repository.full_name, defaultBranch: repository.default_branch, isPrivate: repository.private };
}

function toAccountInstallation({ id, account }: InstallationPayload): GithubAccountInstallation {
  return { installationId: String(id), accountLogin: account.login, accountType: account.type };
}

function repositoryIdsOf(page: { repositories: RepositoryPayload[] }): number[] {
  return page.repositories.map(({ id }) => id);
}

function nextPageUrlOf(response: Response): string | undefined {
  return response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

/** Returning from the loop cancels the body, so an oversized file sent without a length is never read whole. */
async function readBoundedText(response: Response, maxBytes: number): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  for await (const chunk of response.body ?? []) {
    bytesRead += chunk.byteLength;

    if (bytesRead > maxBytes) return undefined;

    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function responseOf({ status, headers, body }: CachedRead): Response {
  return new Response(body, { status, headers });
}

/** Stops at the bound and hands back a response that replays what was read and streams the rest, so a body too large to cache is read only as far as its caller wants. */
async function readUpTo(response: Response, maxBytes: number): Promise<BoundedRead> {
  if (!response.body) return { body: new Uint8Array() };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    chunks.push(chunk.value);
    bytesRead += chunk.value.byteLength;

    if (bytesRead > maxBytes) {
      return {
        unread: new Response(replayThenStream(chunks, reader), { status: response.status, statusText: response.statusText, headers: response.headers })
      };
    }
  }

  return { body: Buffer.concat(chunks) };
}

function replayThenStream(chunks: Uint8Array[], reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach(chunk => controller.enqueue(chunk));
    },
    async pull(controller) {
      const { done, value } = await reader.read();

      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason);
    }
  });
}

/** GitHub also answers 403 for missing permissions, so only a 403 that says it is a rate limit is reported as one. */
function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;

  return response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"));
}

const UNUSABLE_INSTALLATION_ERROR_CODES = new Set(["github_installation_not_found", "github_access_refused", "github_content_not_found"]);

/** A suspended or removed installation can't be checked, so it is left out of the list rather than failing every other one. */
function isUnusableInstallation(error: unknown): boolean {
  return isHttpError(error) && UNUSABLE_INSTALLATION_ERROR_CODES.has(error.errorCode);
}

function githubError(response: Response) {
  const { status } = response;

  if (isRateLimited(response)) {
    return createError(429, "GitHub is limiting requests right now. Try again in a few minutes.", { errorCode: "github_rate_limited" });
  }
  if (status === 403) {
    return createError(403, "GitHub refused to let Console read this repository. Its owner may limit which apps and tokens can read it.", {
      errorCode: "github_access_refused"
    });
  }
  if (status === 404 || status === 409) {
    return createError(404, "GitHub found nothing to read at this repository and branch. Check that both exist and have at least one commit.", {
      errorCode: "github_content_not_found"
    });
  }

  return createError(GITHUB_FAILURE_STATUS, `GitHub could not be read right now (it answered with status ${status}). Try again in a few minutes.`, {
    errorCode: "github_unavailable"
  });
}
