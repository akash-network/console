import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { BUILD_RUNNER_SCRIPT, buildRunnerEnv, type BuildRunnerInput } from "./build-runner";

describe(buildRunnerEnv.name, () => {
  it("returns every value the script reads", () => {
    const env = buildRunnerEnv(
      createInput({
        gitToken: "ghs_installation-token",
        registryCredentials: { host: "registry.example.com", username: "builder", password: "s3cret" },
        insecureRegistryHost: "registry.example.com:5000",
        runImage: "registry.example.com:5000/base/heroku-24:24"
      })
    );

    expect(env).toEqual({
      CONSOLE_REPOSITORY: "akash-network/console",
      CONSOLE_CLONE_URL: "https://github.com/akash-network/console.git",
      CONSOLE_GIT_TOKEN: "ghs_installation-token",
      CONSOLE_COMMIT: "0123456789abcdef0123456789abcdef01234567",
      CONSOLE_IMAGE: "registry.example.com/apps/app-1:build-1",
      CONSOLE_REGISTRY_AUTH: '{"registry.example.com":"Basic YnVpbGRlcjpzM2NyZXQ="}',
      CONSOLE_CREATOR_FLAGS: "-insecure-registry=registry.example.com:5000 -run-image=registry.example.com:5000/base/heroku-24:24",
      CONSOLE_REPORT_URL: "https://console-api.example.com/v1/app-builds/build-1",
      CONSOLE_REPORT_TOKEN: "report-token",
      CONSOLE_BUILD_TIMEOUT_SECONDS: "1800",
      CONSOLE_MAX_SOURCE_KB: "1048576",
      CONSOLE_KEEP_ALIVE: "true"
    });
  });

  it("returns empty values for a public repository and a registry without credentials", () => {
    const env = buildRunnerEnv(createInput({ keepAlive: false }));

    expect(env).toEqual(
      expect.objectContaining({
        CONSOLE_GIT_TOKEN: "",
        CONSOLE_REGISTRY_AUTH: "",
        CONSOLE_CREATOR_FLAGS: "",
        CONSOLE_KEEP_ALIVE: "false"
      })
    );
  });

  it("builds on the registry copy of the run image through a registry with a certificate", () => {
    const env = buildRunnerEnv(createInput({ runImage: "registry.example.com/base/heroku-24:24" }));

    expect(env.CONSOLE_CREATOR_FLAGS).toBe("-run-image=registry.example.com/base/heroku-24:24");
  });

  it("sets every variable the script reads, since the script stops on an unset one", () => {
    const readByScript = new Set(BUILD_RUNNER_SCRIPT.match(/\$\{?CONSOLE_[A-Z_]+/g)?.map(reference => reference.replace(/^\$\{?/, "")));

    expect(Object.keys(buildRunnerEnv(createInput({}))).sort()).toEqual([...readByScript].sort());
  });

  it("writes the build output straight to the log, since a filter in between buffers it and the log only reaches Console when the build ends", () => {
    expect(BUILD_RUNNER_SCRIPT).toContain(') 2>&1 | tee -a "$LOG"');
  });

  function createInput(overrides: Partial<BuildRunnerInput>): BuildRunnerInput {
    return {
      repository: "akash-network/console",
      cloneUrl: "https://github.com/akash-network/console.git",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      image: "registry.example.com/apps/app-1:build-1",
      reportUrl: "https://console-api.example.com/v1/app-builds/build-1",
      reportToken: "report-token",
      timeoutSeconds: 1800,
      maxSourceKb: 1_048_576,
      keepAlive: true,
      ...overrides
    };
  }
});

const GIT_TOKEN = "ghs_installation-token";
const REPORT_TOKEN = "report-token_0123-abcd";
const REGISTRY_CREDENTIALS = { host: "registry.example.com", username: "builder", password: "s3cret" };

describe("BUILD_RUNNER_SCRIPT", { timeout: 20_000 }, () => {
  it("sends the report token and the content type to Console in curl's config on stdin, off curl's command line", async () => {
    const { requests, commands } = await setup({});

    expect(requests.map(({ path, headers }) => [path, headers["x-console-build-token"], headers["content-type"]])).toEqual(
      expect.arrayContaining([
        ["/v1/app-builds/build-1/logs?offset=0", REPORT_TOKEN, "text/plain"],
        ["/v1/app-builds/build-1/result", REPORT_TOKEN, "application/json"]
      ])
    );
    expect(requests.at(-1)?.body).toBe('{"status":"succeeded"}');
    expect(commands.filter(({ name }) => name === "curl")).toHaveLength(requests.length);
    expect(argumentsOf(commands)).not.toContain(REPORT_TOKEN);
  });

  it.each([
    { reason: "quotes and backslashes", reportToken: 'to"ken\\with"quotes', received: 'to"ken\\with"quotes' },
    { reason: "line breaks", reportToken: 'token"\r\nheader = "X-Injected: 1', received: 'token"header = "X-Injected: 1' }
  ])("keeps a report token holding $reason inside its own header", async ({ reportToken, received }) => {
    const { requests } = await setup({ reportToken });

    expect(requests.map(({ headers }) => headers["x-console-build-token"])).toEqual(requests.map(() => received));
    expect(requests.map(({ headers }) => headers["x-injected"])).toEqual(requests.map(() => undefined));
  });

  it("hands the Git auth header to git fetch alone, through its environment rather than its arguments or the repository config", async () => {
    const { commands } = await setup({ gitToken: GIT_TOKEN });
    const authHeader = `Authorization: Basic ${Buffer.from(`x-access-token:${GIT_TOKEN}`).toString("base64")}`;

    expect(commands.filter(({ name }) => name === "git")).toEqual([
      { name: "git", args: ["init", "-q", "."], gitConfig: ["", "", ""], registryAuth: "" },
      { name: "git", args: ["remote", "add", "origin", "https://github.com/acme/web-shop.git"], gitConfig: ["", "", ""], registryAuth: "" },
      {
        name: "git",
        args: ["fetch", "-q", "--depth", "1", "origin", "0123456789abcdef0123456789abcdef01234567"],
        gitConfig: ["1", "http.extraHeader", authHeader],
        registryAuth: ""
      },
      { name: "git", args: ["checkout", "-q", "FETCH_HEAD"], gitConfig: ["", "", ""], registryAuth: "" }
    ]);
    expect(argumentsOf(commands)).not.toContain(GIT_TOKEN);
  });

  it("fetches a public repository without an auth header", async () => {
    const { commands } = await setup({});

    expect(commands.find(({ name, args }) => name === "git" && args[0] === "fetch")?.gitConfig).toEqual(["", "", ""]);
  });

  it("gives the registry credentials to the lifecycle alone", async () => {
    const { commands } = await setup({ gitToken: GIT_TOKEN, registryCredentials: REGISTRY_CREDENTIALS });

    expect(commands.filter(({ registryAuth }) => registryAuth).map(({ name, args, registryAuth }) => [name, args[1], registryAuth])).toEqual([
      ["timeout", "/cnb/lifecycle/creator", '{"registry.example.com":"Basic YnVpbGRlcjpzM2NyZXQ="}']
    ]);
  });

  async function setup(input: Partial<BuildRunnerInput>) {
    const workDir = mkdtempSync(join(tmpdir(), "build-runner-"));
    onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));
    const { url, requests } = await startConsoleStub();
    const commandsFile = join(workDir, "commands");
    const binDir = join(workDir, "bin");
    mkdirSync(binDir);
    writeFileSync(commandsFile, "");
    writeRecordingStub({ binDir, name: "git", commandsFile, ending: "exit 0" });
    writeRecordingStub({ binDir, name: "timeout", commandsFile, ending: "exit 0" });
    writeRecordingStub({ binDir, name: "curl", commandsFile, ending: `exec "${pathOf("curl")}" "$@"` });

    const runner = spawn("sh", ["-c", BUILD_RUNNER_SCRIPT.replace("STATE=/tmp/console-build", `STATE=${join(workDir, "state")}`)], {
      env: { ...buildRunnerEnv(createScriptInput({ reportUrl: `${url}/v1/app-builds/build-1`, ...input })), PATH: `${binDir}:${process.env.PATH}` },
      stdio: "ignore"
    });
    const [exitCode] = await once(runner, "close");

    expect(exitCode).toBe(0);

    return { requests, commands: recordedCommandsOf(commandsFile) };
  }
});

async function startConsoleStub() {
  const requests: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push({ path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks).toString() });
    response.writeHead(204).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
  });

  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

function writeRecordingStub({ binDir, name, commandsFile, ending }: { binDir: string; name: string; commandsFile: string; ending: string }) {
  const record = [
    `printf '%s\\037' "${name}"`,
    `for argument in "$@"; do printf '%s\\035' "$argument"; done`,
    `printf '\\037%s\\037%s\\037%s\\037%s\\036' "\${GIT_CONFIG_COUNT-}" "\${GIT_CONFIG_KEY_0-}" "\${GIT_CONFIG_VALUE_0-}" "\${CNB_REGISTRY_AUTH-}"`
  ].join("; ");
  writeFileSync(join(binDir, name), `#!/bin/sh\n{ ${record}; } >> "${commandsFile}"\n${ending}\n`);
  chmodSync(join(binDir, name), 0o755);
}

function recordedCommandsOf(commandsFile: string) {
  return readFileSync(commandsFile, "utf8")
    .split("\x1e")
    .filter(Boolean)
    .map(record => {
      const [name, args, gitConfigCount, gitConfigKey, gitConfigValue, registryAuth] = record.split("\x1f");

      return { name, args: args.split("\x1d").slice(0, -1), gitConfig: [gitConfigCount, gitConfigKey, gitConfigValue], registryAuth };
    });
}

function argumentsOf(commands: ReturnType<typeof recordedCommandsOf>): string {
  return commands.flatMap(({ args }) => args).join(" ");
}

function pathOf(command: string): string {
  return spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).stdout.trim();
}

function createScriptInput(overrides: Partial<BuildRunnerInput> & { reportUrl: string }): BuildRunnerInput {
  return {
    repository: "acme/web-shop",
    cloneUrl: "https://github.com/acme/web-shop.git",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    image: "registry.example.com/apps/app-1:build-1",
    reportToken: REPORT_TOKEN,
    timeoutSeconds: 1800,
    maxSourceKb: 1_048_576,
    keepAlive: false,
    ...overrides
  };
}
