import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const FAKE_GITHUB_OAUTH_CODE = "fake-github-oauth-code";
const FAKE_USER_TOKEN = "ghu_fake_user_token";

type Options = {
  port?: number;
  /** Where the fake install screen sends the browser back to. */
  consoleUrl: string;
  /** Where push and installation events are delivered. */
  webhookUrl: string;
  webhookSecret: string;
  installationId?: number;
  accountLogin?: string;
};

type Repository = { id: number; fullName: string; isPrivate: boolean; bareDir: string; workDir: string };

type FileSet = Record<string, string>;

/**
 * Stands in for github.com and api.github.com with real Git repositories behind it: the REST calls Console makes, the install and authorize
 * round trip, clones over HTTP and signed webhooks. Repositories live in a temporary directory, so a build clones them like any other remote.
 */
export class FakeGithub {
  readonly installationId: number;
  readonly accountLogin: string;
  readonly #root = mkdtempSync(join(tmpdir(), "fake-github-"));
  readonly #repositories = new Map<string, Repository>();
  readonly #installationTokens = new Set<string>();
  readonly #userTokensByCode = new Map<string, string>([[FAKE_GITHUB_OAUTH_CODE, FAKE_USER_TOKEN]]);
  /** Undefined for a user who can read every repository of the installation. */
  readonly #readableRepositoriesByUserToken = new Map<string, string[] | undefined>([[FAKE_USER_TOKEN, undefined]]);
  #server?: Server;
  #url = "";

  constructor(private readonly options: Options) {
    this.installationId = options.installationId ?? 4242;
    this.accountLogin = options.accountLogin ?? "acme";
  }

  get url(): string {
    return this.#url;
  }

  async start(): Promise<this> {
    const server = createServer((request, response) => {
      this.#route(request, response).catch(error => {
        response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: String(error) }));
      });
    });
    this.#server = server;
    await new Promise<void>(resolve => server.listen(this.options.port ?? 0, resolve));
    const address = server.address();
    this.#url = `http://localhost:${typeof address === "object" && address ? address.port : this.options.port}`;

    return this;
  }

  async close(): Promise<void> {
    await new Promise(resolve => (this.#server ? this.#server.close(resolve) : resolve(undefined)));
    rmSync(this.#root, { recursive: true, force: true });
  }

  createRepository(fullName: string, files: FileSet, { isPrivate = false, branch = "main" }: { isPrivate?: boolean; branch?: string } = {}): string {
    const bareDir = join(this.#root, "repositories", `${fullName}.git`);
    const workDir = join(this.#root, "work", fullName);
    mkdirSync(bareDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    git(bareDir, "init", "--quiet", "--bare", `--initial-branch=${branch}`);
    git(bareDir, "config", "uploadpack.allowAnySHA1InWant", "true");
    git(bareDir, "config", "http.receivepack", "false");
    git(workDir, "init", "--quiet", `--initial-branch=${branch}`);
    git(workDir, "remote", "add", "origin", bareDir);
    this.#repositories.set(fullName, { id: 1000 + this.#repositories.size, fullName, isPrivate, bareDir, workDir });

    return this.commit(fullName, files, "Initial commit", branch);
  }

  /** Commits like a developer would and then tells Console, as GitHub does after every push. */
  async push(fullName: string, files: FileSet, message: string, branch = "main"): Promise<string> {
    const sha = this.commit(fullName, files, message, branch);
    const response = await this.deliver("push", this.pushEventOf(fullName, { sha, message, branch }));

    if (!response.ok) throw new Error(`Console refused the push of ${sha} with status ${response.status}`);

    return sha;
  }

  /** The body GitHub sends after a push of `sha` to `branch`. */
  pushEventOf(fullName: string, { sha, message, branch = "main" }: { sha: string; message: string; branch?: string }) {
    return {
      ref: `refs/heads/${branch}`,
      after: sha,
      deleted: false,
      repository: { full_name: fullName },
      installation: { id: this.installationId },
      head_commit: { id: sha, message, author: { name: "Ada Lovelace" } }
    };
  }

  /** Signs with the webhook secret unless told otherwise, which is how a forged delivery is made. */
  async deliver(event: string, payload: object, deliveryId: string = randomUUID(), secret: string = this.options.webhookSecret): Promise<Response> {
    const body = JSON.stringify(payload);

    return await fetch(this.options.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`
      },
      body
    });
  }

  /** Commits and pushes to the repository without delivering a webhook. */
  commit(fullName: string, files: FileSet, message: string, branch = "main"): string {
    const { workDir } = this.#require(fullName);

    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(workDir, path)), { recursive: true });
      writeFileSync(join(workDir, path), content);
    }

    git(workDir, "checkout", "--quiet", "-B", branch);
    git(workDir, "add", "--all");
    git(workDir, "-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com", "commit", "--quiet", "--message", message);
    git(workDir, "push", "--quiet", "origin", branch);

    return git(workDir, "rev-parse", "HEAD");
  }

  /** Returns the OAuth code of a GitHub user who can read only the named repositories of the installation, like an outside collaborator. */
  addCollaborator(repositories: string[]): string {
    const code = `fake-collaborator-code-${randomUUID()}`;
    const token = `ghu_fake_${randomUUID()}`;
    this.#userTokensByCode.set(code, token);
    this.#readableRepositoriesByUserToken.set(token, repositories);

    return code;
  }

  #require(fullName: string): Repository {
    const repository = this.#repositories.get(fullName);

    if (!repository) throw new Error(`Unknown fake repository ${fullName}`);

    return repository;
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.#url);
    const path = url.pathname;
    const gitRequest = /^\/([^/]+\/[^/]+)\.git(\/.*)$/.exec(path);
    const repositoryRequest = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);

    if (gitRequest) return this.#serveGit(request, response, url, gitRequest[1]);
    if (repositoryRequest) return this.#serveRepository(request, response, url, repositoryRequest[1], repositoryRequest[2] ?? "");

    if (request.method === "GET" && /^\/apps\/[^/]+\/installations\/new$/.test(path)) return this.#serveInstallScreen(response, url);
    if (request.method === "GET" && path === "/login/oauth/authorize") return this.#serveAuthorizeScreen(response, url);
    if (request.method === "POST" && path === "/login/oauth/access_token") return this.#exchangeCode(request, response);
    if (request.method === "GET" && path === "/user/installations") {
      return this.#repositoriesReadableBy(request) ? json(response, 200, { installations: [this.#installation] }) : json(response, 401, {});
    }
    if (request.method === "GET" && path === `/user/installations/${this.installationId}/repositories`) {
      const repositories = this.#repositoriesReadableBy(request);
      return repositories ? json(response, 200, repositoryListOf(repositories)) : json(response, 401, {});
    }
    if (request.method === "POST" && path === `/app/installations/${this.installationId}/access_tokens`) return this.#mintInstallationToken(response);
    if (request.method === "GET" && path === "/installation/repositories") {
      if (!this.#isInstallation(request)) return json(response, 401, {});
      return json(response, 200, repositoryListOf([...this.#repositories.values()]));
    }

    json(response, 404, { message: "Not Found" });
  }

  get #installation() {
    return { id: this.installationId, account: { login: this.accountLogin, type: "Organization" } };
  }

  #isInstallation(request: IncomingMessage): boolean {
    const token = bearerTokenOf(request);

    return !!token && this.#installationTokens.has(token);
  }

  #repositoriesReadableBy(request: IncomingMessage): Repository[] | undefined {
    const token = bearerTokenOf(request);

    if (!token || !this.#readableRepositoriesByUserToken.has(token)) return undefined;

    const readable = this.#readableRepositoriesByUserToken.get(token);

    return [...this.#repositories.values()].filter(({ fullName }) => !readable || readable.includes(fullName));
  }

  #mintInstallationToken(response: ServerResponse): void {
    const token = `ghs_fake_${randomUUID()}`;
    this.#installationTokens.add(token);
    json(response, 201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  }

  async #exchangeCode(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { code } = JSON.parse(await bodyOf(request)) as { code?: string };

    const userToken = code && this.#userTokensByCode.get(code);

    json(response, 200, userToken ? { access_token: userToken } : { error: "bad_verification_code" });
  }

  #serveInstallScreen(response: ServerResponse, url: URL): void {
    const back = new URL("/apps/github/callback", this.options.consoleUrl);
    back.searchParams.set("installation_id", String(this.installationId));
    back.searchParams.set("setup_action", "install");
    back.searchParams.set("code", FAKE_GITHUB_OAUTH_CODE);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    const repositories = [...this.#repositories.values()].map(({ fullName }) => `<li>${fullName}</li>`).join("");

    response.writeHead(200, { "content-type": "text/html" }).end(
      `<!doctype html><title>Install Akash Console (fake GitHub)</title>
      <body style="font-family: system-ui; max-width: 560px; margin: 80px auto">
        <p style="color: #b45309">This page stands in for GitHub in local tests.</p>
        <h1>Install Akash Console</h1>
        <p>on <strong>${this.accountLogin}</strong>, with read access to code in:</p>
        <ul>${repositories}</ul>
        <a id="install" href="${back.toString()}" style="display: inline-block; padding: 10px 16px; background: #1f883d; color: white; border-radius: 6px; text-decoration: none">Install &amp; Authorize</a>
      </body>`
    );
  }

  #serveAuthorizeScreen(response: ServerResponse, url: URL): void {
    const back = new URL("/apps/github/callback", this.options.consoleUrl);
    back.searchParams.set("code", FAKE_GITHUB_OAUTH_CODE);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");

    response.writeHead(200, { "content-type": "text/html" }).end(
      `<!doctype html><title>Authorize Akash Console (fake GitHub)</title>
      <body style="font-family: system-ui; max-width: 560px; margin: 80px auto">
        <p style="color: #b45309">This page stands in for GitHub in local tests.</p>
        <h1>Authorize Akash Console</h1>
        <a id="authorize" href="${back.toString()}" style="display: inline-block; padding: 10px 16px; background: #1f883d; color: white; border-radius: 6px; text-decoration: none">Authorize</a>
      </body>`
    );
  }

  #serveRepository(request: IncomingMessage, response: ServerResponse, url: URL, fullName: string, rest: string): void {
    const repository = this.#repositories.get(fullName);

    if (!repository || (repository.isPrivate && !this.#isInstallation(request))) return json(response, 404, { message: "Not Found" });

    const ref = url.searchParams.get("ref") ?? "HEAD";
    const commitRequest = /^\/commits\/(.+)$/.exec(rest);
    const fileRequest = /^\/contents\/(.+)$/.exec(rest);

    try {
      if (rest === "") return json(response, 200, toRepositoryPayload(repository));
      if (rest === "/branches") {
        const branches = git(repository.bareDir, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean);
        return json(
          response,
          200,
          branches.map(name => ({ name }))
        );
      }
      if (commitRequest) {
        const [sha, author, message] = git(repository.bareDir, "log", "-1", "--format=%H%x00%an%x00%B", decodeURIComponent(commitRequest[1])).split("\0");
        return json(response, 200, { sha, commit: { message: message.trim(), author: { name: author } } });
      }
      if (rest === "/contents") return json(response, 200, treeEntriesOf(repository.bareDir, ref));
      if (fileRequest) {
        const path = decodeURIComponent(fileRequest[1]);

        if (git(repository.bareDir, "cat-file", "-t", `${ref}:${path}`) === "tree")
          return json(response, 200, treeEntriesOf(repository.bareDir, `${ref}:${path}`));
        if (request.headers.accept !== "application/vnd.github.raw+json") return json(response, 200, { name: path.split("/").pop(), path, type: "file" });

        const content = git(repository.bareDir, "show", `${ref}:${path}`);
        response.writeHead(200, { "content-type": "text/plain", "content-length": Buffer.byteLength(content) }).end(content);
        return;
      }
    } catch {
      return json(response, 404, { message: "Not Found" });
    }

    json(response, 404, { message: "Not Found" });
  }

  /** Hands the request to Git's own HTTP backend, so a clone here is byte for byte what a clone from any Git server is. */
  #serveGit(request: IncomingMessage, response: ServerResponse, url: URL, fullName: string): void {
    const repository = this.#repositories.get(fullName);
    const basicToken = Buffer.from(request.headers.authorization?.replace(/^Basic /, "") ?? "", "base64")
      .toString()
      .split(":")[1];

    if (!repository || (repository.isPrivate && !this.#installationTokens.has(basicToken))) {
      response.writeHead(repository ? 401 : 404, { "www-authenticate": 'Basic realm="fake-github"' }).end();
      return;
    }

    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: join(this.#root, "repositories"),
        GIT_HTTP_EXPORT_ALL: "1",
        REQUEST_METHOD: request.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        CONTENT_LENGTH: request.headers["content-length"] ?? "",
        HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"] ?? ""),
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
        REMOTE_ADDR: "127.0.0.1"
      }
    });
    let head = Buffer.alloc(0);
    let headSent = false;

    request.pipe(backend.stdin);
    backend.stdout.on("data", (chunk: Buffer) => {
      if (headSent) return void response.write(chunk);

      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) return;

      for (const line of head.subarray(0, end).toString().split("\r\n")) {
        const separator = line.indexOf(": ");
        const [name, value] = [line.slice(0, separator), line.slice(separator + 2)];
        if (name.toLowerCase() === "status") response.statusCode = Number(value.split(" ")[0]);
        else response.setHeader(name, value);
      }
      headSent = true;
      response.write(head.subarray(end + 4));
    });
    backend.on("close", () => response.end());
  }
}

function toRepositoryPayload({ id, fullName, isPrivate }: Repository) {
  return { id, full_name: fullName, default_branch: "main", private: isPrivate };
}

function repositoryListOf(repositories: Repository[]) {
  return { total_count: repositories.length, repositories: repositories.map(toRepositoryPayload) };
}

function bearerTokenOf(request: IncomingMessage): string | undefined {
  return request.headers.authorization?.replace(/^Bearer /, "");
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function treeEntriesOf(bareDir: string, treeish: string) {
  const entries = git(bareDir, "ls-tree", treeish).split("\n").filter(Boolean);

  return entries.map(entry => ({ name: entry.split("\t")[1], type: entry.includes(" blob ") ? "file" : "dir" }));
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);

  return Buffer.concat(chunks).toString();
}
