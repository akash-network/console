import createError from "http-errors";
import { singleton } from "tsyringe";

import { signGithubAppJwt } from "@src/git-deployment/lib/github-app-jwt/github-app-jwt";
import type { RepositoryReference } from "@src/git-deployment/lib/repository-reference/repository-reference";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

const REQUEST_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 100;
/** Bounds what Console reads from a repository it knows nothing about. */
export const MAX_REPOSITORY_FILE_BYTES = 256 * 1024;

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

/** Every call Console makes to GitHub, so another Git provider can later stand behind the same shape. */
@singleton()
export class GithubService {
  constructor(@InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig) {}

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

  cloneUrl({ owner, name }: RepositoryReference): string {
    return new URL(`/${owner}/${name}.git`, this.config.GITHUB_WEB_URL).toString();
  }

  /** The user token proves who is connecting and is dropped once the installation is checked: Console keeps no GitHub token. */
  async findInstallationOfUser(code: string, installationId: string): Promise<GithubAccountInstallation | undefined> {
    const { clientId, clientSecret } = this.#requireApp();
    const response = await fetch(new URL("/login/oauth/access_token", this.config.GITHUB_WEB_URL), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const { access_token: userToken } = (response.ok ? await response.json() : {}) as { access_token?: string };

    if (!userToken) throw createError(400, "GitHub did not accept this authorization. Start connecting again.", { errorCode: "github_authorization_refused" });

    const { installations } = await this.#get<{ installations: InstallationPayload[] }>(`/user/installations?per_page=${PAGE_SIZE}`, userToken);
    const installation = installations.find(({ id }) => String(id) === installationId);

    return installation && toAccountInstallation(installation);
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

    if (!response.ok) throw githubError(response.status);

    return ((await response.json()) as { token: string }).token;
  }

  async listInstallationRepositories(installationId: string): Promise<GithubRepository[]> {
    const token = await this.createInstallationToken(installationId);
    const { repositories } = await this.#get<{ repositories: RepositoryPayload[] }>(`/installation/repositories?per_page=${PAGE_SIZE}`, token);

    return repositories.map(toRepository);
  }

  async findRepository(reference: RepositoryReference, token?: string): Promise<GithubRepository | undefined> {
    const repository = await this.#find<RepositoryPayload>(pathOf(reference), token);

    return repository && toRepository(repository);
  }

  async listBranches(reference: RepositoryReference, token?: string): Promise<string[]> {
    const branches = await this.#get<{ name: string }[]>(`${pathOf(reference)}/branches?per_page=${PAGE_SIZE}`, token);

    return branches.map(({ name }) => name);
  }

  async findCommit(reference: RepositoryReference, branch: string, token?: string): Promise<GithubCommit | undefined> {
    const commit = await this.#find<{ sha: string; commit: { message: string; author: { name: string } | null } }>(
      `${pathOf(reference)}/commits/${encodeURIComponent(branch)}`,
      token
    );

    return commit && { sha: commit.sha, message: commit.commit.message, author: commit.commit.author?.name ?? null };
  }

  /** Names of the files at the top of the repository, which is all detection looks at. */
  async listRootFiles(reference: RepositoryReference, branch: string, token?: string): Promise<string[]> {
    const entries = await this.#get<{ name: string; type: string }[]>(`${pathOf(reference)}/contents?ref=${encodeURIComponent(branch)}`, token);

    return entries.filter(({ type }) => type === "file").map(({ name }) => name);
  }

  /** Undefined for a missing file and for one over the size bound, which detection treats the same way. */
  async readFile(reference: RepositoryReference, path: string, branch: string, token?: string): Promise<string | undefined> {
    const response = await this.#request(`${pathOf(reference)}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(branch)}`, token, {
      Accept: "application/vnd.github.raw+json"
    });

    if (response.status === 404) return undefined;
    if (!response.ok) throw githubError(response.status);
    if (Number(response.headers.get("content-length") ?? 0) > MAX_REPOSITORY_FILE_BYTES) return undefined;

    const content = await response.text();

    return Buffer.byteLength(content) > MAX_REPOSITORY_FILE_BYTES ? undefined : content;
  }

  #requireApp(): GithubAppCredentials {
    const app = this.app;

    if (!app) throw createError(503, "GitHub is not connected to this Console environment", { errorCode: "github_app_not_configured" });

    return app;
  }

  async #get<T>(path: string, token?: string): Promise<T> {
    const response = await this.#request(path, token);

    if (!response.ok) throw githubError(response.status);

    return (await response.json()) as T;
  }

  async #find<T>(path: string, token?: string): Promise<T | undefined> {
    const response = await this.#request(path, token);

    if (response.status === 404) return undefined;
    if (!response.ok) throw githubError(response.status);

    return (await response.json()) as T;
  }

  /** Reads made for no installation fall back to Console's own token, which only lifts GitHub's anonymous rate limit: callers still refuse private repositories. */
  async #request(path: string, token?: string, headers: Record<string, string> = {}): Promise<Response> {
    return await fetch(`${this.config.GITHUB_API_URL}${path}`, {
      headers: { ...githubHeaders(token ?? this.config.GITHUB_PAT), ...headers },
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

function toRepository(repository: RepositoryPayload): GithubRepository {
  return { id: String(repository.id), fullName: repository.full_name, defaultBranch: repository.default_branch, isPrivate: repository.private };
}

function toAccountInstallation({ id, account }: InstallationPayload): GithubAccountInstallation {
  return { installationId: String(id), accountLogin: account.login, accountType: account.type };
}

function githubError(status: number) {
  const isRateLimited = status === 403 || status === 429;

  return createError(
    isRateLimited ? 429 : 502,
    isRateLimited ? "GitHub is limiting requests right now. Try again in a few minutes." : `GitHub answered with status ${status}`,
    {
      errorCode: isRateLimited ? "github_rate_limited" : "github_unavailable"
    }
  );
}
