import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, setDefaultTimeout } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUILD_RUNNER_SCRIPT, buildRunnerEnv, type BuildRunnerInput } from "./build-runner";

describe(buildRunnerEnv.name, () => {
  it("returns every value the script reads", () => {
    const env = buildRunnerEnv(
      createInput({
        gitToken: "ghs_installation-token",
        registryCredentials: { host: "registry.example.com", username: "builder", password: "s3cret" },
        insecureRegistryHost: "registry.example.com:5000",
        runImage: "registry.example.com:5000/base/heroku-24:24",
        rootDirectory: "apps/web"
      })
    );

    expect(env).toEqual({
      CONSOLE_REPOSITORY: "akash-network/console",
      CONSOLE_CLONE_URL: "https://github.com/akash-network/console.git",
      CONSOLE_GIT_TOKEN: "ghs_installation-token",
      CONSOLE_COMMIT: "0123456789abcdef0123456789abcdef01234567",
      CONSOLE_APP_DIR: "apps/web",
      CONSOLE_IMAGE: "registry.example.com/apps/app-1:build-1",
      CONSOLE_REGISTRY_AUTH: '{"registry.example.com":"Basic YnVpbGRlcjpzM2NyZXQ="}',
      CONSOLE_CREATOR_FLAGS: "-insecure-registry=registry.example.com:5000 -run-image=registry.example.com:5000/base/heroku-24:24",
      CONSOLE_REPORT_URL: "https://console-api.example.com/v1/app-builds/build-1",
      CONSOLE_REPORT_TOKEN: "report-token",
      CONSOLE_BUILD_TIMEOUT_SECONDS: "1800",
      CONSOLE_MAX_SOURCE_KB: "1048576",
      CONSOLE_KEEP_ALIVE: "true",
      CONSOLE_APP_ENV: ""
    });
  });

  it("carries the App's variables in one runner variable of names and base64 values, so none of them reaches the runner's own environment", () => {
    const env = buildRunnerEnv(createInput({ appEnv: { NEXT_PUBLIC_API_URL: "https://api.example.com", PATH: "/nowhere", EMPTY: "" } }));

    expect(env.CONSOLE_APP_ENV).toBe("NEXT_PUBLIC_API_URL:aHR0cHM6Ly9hcGkuZXhhbXBsZS5jb20= PATH:L25vd2hlcmU= EMPTY:");
    expect(Object.keys(env).filter(name => !name.startsWith("CONSOLE_"))).toEqual([]);
  });

  it("drops an App variable whose name could not be a plain file name", () => {
    const env = buildRunnerEnv(createInput({ appEnv: { "../escape": "a", "1ST": "b", "WITH SPACE": "c", "A:B": "d", "": "e", _KEPT_1: "f" } }));

    expect(env.CONSOLE_APP_ENV).toBe("_KEPT_1:Zg==");
  });

  it("returns empty values for a public repository and a registry without credentials", () => {
    const env = buildRunnerEnv(createInput({ keepAlive: false }));

    expect(env).toEqual(
      expect.objectContaining({
        CONSOLE_GIT_TOKEN: "",
        CONSOLE_APP_DIR: "",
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
      appEnv: {},
      keepAlive: true,
      ...overrides
    };
  }
});

const GIT_TOKEN = "ghs_installation-token";
const REPORT_TOKEN = "report-token_0123-abcd";
const REGISTRY_CREDENTIALS = { host: "registry.example.com", username: "builder", password: "s3cret" };
const PUSHED_DIGEST = `sha256:${"c0ffee".repeat(10)}abcd`;

setDefaultTimeout(20_000);

describe("BUILD_RUNNER_SCRIPT", () => {
  it("sends the report token and the content type to Console in curl's config on stdin, off curl's command line", async () => {
    const { requests, commands, exitCode } = await setup({});

    expect(exitCode).toBe(0);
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

  it("reports the digest the lifecycle pushed, read from the report it writes into the runner's state", async () => {
    const { requests, commands, state } = await setup({ creatorEnding: writeLifecycleReport(`  digest = "${PUSHED_DIGEST}"`) });

    expect(creatorArgumentsOf(commands)).toContain(`-report=${state}/report.toml`);
    expect(requests.at(-1)?.body).toBe(`{"status":"succeeded","digest":"${PUSHED_DIGEST}"}`);
  });

  it.each([
    { reason: "names no digest", report: "  manifest-size = 1234" },
    { reason: "holds a digest that is not a sha256 one", report: `  digest = "sha512:${"a".repeat(128)}"` },
    { reason: "holds a digest followed by more than the closing quote", report: `  digest = "${PUSHED_DIGEST}","sha256:${"b".repeat(64)}"` },
    { reason: "holds a digest in upper case", report: `  digest = "${PUSHED_DIGEST.toUpperCase().replace("SHA256", "sha256")}"` }
  ])("reports success without a digest when the lifecycle's report $reason", async ({ report }) => {
    const { requests } = await setup({ creatorEnding: writeLifecycleReport(report) });

    expect(requests.at(-1)?.body).toBe('{"status":"succeeded"}');
  });

  it("reports the first digest of a lifecycle report naming more than one", async () => {
    const { requests } = await setup({ creatorEnding: writeLifecycleReport(`  digest = "${PUSHED_DIGEST}"\n  digest = "sha256:${"b".repeat(64)}"`) });

    expect(requests.at(-1)?.body).toBe(`{"status":"succeeded","digest":"${PUSHED_DIGEST}"}`);
  });

  it("reports no digest for a failed build, even when the lifecycle wrote one", async () => {
    const { requests, exitCode } = await setup({ creatorEnding: writeLifecycleReport(`  digest = "${PUSHED_DIGEST}"`, 1) });

    expect(exitCode).toBe(1);
    expect(requests.at(-1)?.body).toBe('{"status":"failed"}');
  });

  it("hands the Git auth header to git fetch alone, through its environment rather than its arguments or the repository config", async () => {
    const { commands } = await setup({ gitToken: GIT_TOKEN });
    const authHeader = `Authorization: Basic ${Buffer.from(`x-access-token:${GIT_TOKEN}`).toString("base64")}`;

    expect(commands.filter(({ name }) => name === "git")).toEqual([
      { name: "git", args: ["init", "-q", "."], gitConfig: ["", "", ""], allowedProtocols: "", registryAuth: "" },
      {
        name: "git",
        args: ["remote", "add", "origin", "https://github.com/acme/web-shop.git"],
        gitConfig: ["", "", ""],
        allowedProtocols: "",
        registryAuth: ""
      },
      {
        name: "git",
        args: ["fetch", "-q", "--depth", "1", "origin", "0123456789abcdef0123456789abcdef01234567"],
        gitConfig: ["1", "http.extraHeader", authHeader],
        allowedProtocols: "",
        registryAuth: ""
      },
      { name: "git", args: ["checkout", "-q", "FETCH_HEAD"], gitConfig: ["", "", ""], allowedProtocols: "", registryAuth: "" }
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

  it("writes each App variable byte for byte to its own file of the platform directory it hands the lifecycle", async () => {
    const appEnv = {
      NEXT_PUBLIC_API_URL: "https://api.example.com",
      MULTILINE: "line one\nline \"two\" with \\ and 'quotes'\n",
      UNICODE: "caf\u00e9 \u2603",
      EMPTY: ""
    };
    const { commands, platformDir } = await setup({ appEnv });

    expect(readdirSync(join(platformDir, "env")).sort()).toEqual(Object.keys(appEnv).sort());
    expect(Object.fromEntries(Object.keys(appEnv).map(name => [name, readFileSync(join(platformDir, "env", name), "utf8")]))).toEqual(appEnv);
    expect(commands.find(({ name }) => name === "timeout")?.args).toContain(`-platform=${platformDir}`);
  });

  it("hands an empty platform directory to the lifecycle for an App without variables", async () => {
    const { platformDir, logs } = await setup({});

    expect(readdirSync(join(platformDir, "env"))).toEqual([]);
    expect(logs).toContain("Passing 0 App variables to the build\n");
  });

  it("never runs an App variable's value as shell code", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "build-runner-injection-"));
    onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));
    const injected = join(workDir, "injected");
    const appEnv = { SUBSHELL: `$(touch ${injected})`, BACKTICKS: `\`touch ${injected}\``, BREAKOUT: `"; touch ${injected}; echo "` };
    const { platformDir } = await setup({ appEnv });

    expect(existsSync(injected)).toBe(false);
    expect(readFileSync(join(platformDir, "env", "BREAKOUT"), "utf8")).toBe(appEnv.BREAKOUT);
  });

  it("keeps App variables off every command line and out of the build log, logging only how many were passed", async () => {
    const secret = `npm_${faker.string.alphanumeric(36)}`;
    const { commands, logs } = await setup({ appEnv: { NPM_TOKEN: secret, NEXT_PUBLIC_API_URL: "https://api.example.com" } });

    expect(argumentsOf(commands)).not.toContain(secret);
    expect(argumentsOf(commands)).not.toContain(Buffer.from(secret).toString("base64"));
    expect(logs).not.toContain(secret);
    expect(logs).toContain("Passing 2 App variables to the build\n");
  });

  it("leaves the runner's own variables alone when the App sets ones of the same name", async () => {
    const { commands, platformDir } = await setup({ appEnv: { PATH: "/nowhere", CONSOLE_IMAGE: "attacker.example.com/image" } });

    expect(commands.find(({ name }) => name === "timeout")).toMatchObject({
      args: expect.arrayContaining(["/cnb/lifecycle/creator", "registry.example.com/apps/app-1:build-1"]),
      registryAuth: ""
    });
    expect(readFileSync(join(platformDir, "env", "PATH"), "utf8")).toBe("/nowhere");
  });

  it("skips an item of the App variables whose name could leave the platform directory", async () => {
    const encoded = (value: string) => Buffer.from(value).toString("base64");
    const { platformDir, state } = await setup({
      rawAppEnv: `../escape:${encoded("a")} 1ST:${encoded("b")} :${encoded("c")} env/NESTED:${encoded("d")} KEPT:${encoded("e")}`
    });

    expect(readdirSync(join(platformDir, "env"))).toEqual(["KEPT"]);
    expect(existsSync(join(state, "escape"))).toBe(false);
    expect(existsSync(join(platformDir, "escape"))).toBe(false);
  });

  it("builds the repository root when the App names no root directory", async () => {
    const { commands, state } = await setup({});

    expect(creatorArgumentsOf(commands)).toContain(`-app=${state}/source`);
  });

  it("builds the root directory of a monorepo", async () => {
    const { commands, exitCode, sourceDir } = await setup({
      rootDirectory: "apps/web",
      checkout: ({ sourceDir }) => mkdirSync(join(sourceDir, "apps/web"), { recursive: true })
    });

    expect(exitCode).toBe(0);
    expect(creatorArgumentsOf(commands)).toContain(`-app=${realpathSync(sourceDir)}/apps/web`);
  });

  it("builds a root directory reached through a link that stays inside the checkout", async () => {
    const { commands, exitCode, sourceDir } = await setup({
      rootDirectory: "apps/web",
      checkout: ({ sourceDir }) => {
        mkdirSync(join(sourceDir, "packages/web"), { recursive: true });
        mkdirSync(join(sourceDir, "apps"));
        symlinkSync("../packages/web", join(sourceDir, "apps/web"));
      }
    });

    expect(exitCode).toBe(0);
    expect(creatorArgumentsOf(commands)).toContain(`-app=${realpathSync(sourceDir)}/packages/web`);
  });

  it("keeps a trailing newline of the resolved root directory instead of building a sibling it names", async () => {
    const { commands, exitCode, sourceDir } = await setup({
      rootDirectory: "apps/web",
      checkout: ({ sourceDir, workDir }) => {
        mkdirSync(join(workDir, "outside"));
        mkdirSync(join(sourceDir, "apps/x\n"), { recursive: true });
        symlinkSync("x\n", join(sourceDir, "apps/web"));
        symlinkSync(join(workDir, "outside"), join(sourceDir, "apps/x"));
      }
    });

    expect(exitCode).toBe(0);
    expect(creatorArgumentsOf(commands)).toContain(`-app=${realpathSync(sourceDir)}/apps/x\n`);
  });

  it("passes a root directory with shell syntax in its name as data, never as code", async () => {
    const rootDirectory = "apps/$(touch pwned)`touch pwned`;touch pwned";
    const { commands, exitCode, sourceDir } = await setup({
      rootDirectory,
      checkout: ({ sourceDir }) => mkdirSync(join(sourceDir, rootDirectory), { recursive: true })
    });

    expect(exitCode).toBe(0);
    expect(creatorArgumentsOf(commands)).toContain(`-app=${realpathSync(sourceDir)}/${rootDirectory}`);
    expect(existsSync(join(sourceDir, "pwned"))).toBe(false);
  });

  it.each([
    { reason: "is missing from the commit", checkout: () => undefined },
    { reason: "names a file", checkout: ({ sourceDir }: CheckoutPaths) => writeFileSync(join(sourceDir, "web"), "") }
  ])("fails the build without running the lifecycle when the root directory $reason", async ({ checkout }) => {
    const { commands, exitCode, log, requests } = await setup({ rootDirectory: "web", checkout });

    expect(exitCode).toBe(1);
    expect(log).toContain("The root directory web is not a directory of this commit\n");
    expect(commands.filter(({ name }) => name === "timeout")).toEqual([]);
    expect(requests.at(-1)?.body).toBe('{"status":"failed"}');
  });

  it.each([
    { target: "an absolute path outside", linkTo: ({ workDir }: CheckoutPaths) => join(workDir, "outside") },
    { target: "a relative path outside", linkTo: () => "../../outside" },
    { target: "the folder holding the checkout", linkTo: () => ".." },
    { target: "a sibling whose name starts like the checkout", linkTo: ({ workDir }: CheckoutPaths) => join(workDir, "state/source-elsewhere") }
  ])("fails the build without running the lifecycle when the root directory links to $target", async ({ linkTo }) => {
    const { commands, exitCode, log, requests } = await setup({
      rootDirectory: "web",
      checkout: paths => {
        mkdirSync(join(paths.workDir, "outside"));
        mkdirSync(join(paths.workDir, "state/source-elsewhere"));
        symlinkSync(linkTo(paths), join(paths.sourceDir, "web"));
      }
    });

    expect(exitCode).toBe(1);
    expect(log).toContain("The root directory web leads out of the repository\n");
    expect(commands.filter(({ name }) => name === "timeout")).toEqual([]);
    expect(requests.at(-1)?.body).toBe('{"status":"failed"}');
  });

  it("fetches the submodules of a commit that has them over https only, without the Git token, before measuring the source", async () => {
    const { commands, exitCode, logs } = await setup({
      gitToken: GIT_TOKEN,
      checkout: ({ sourceDir }) => writeFileSync(join(sourceDir, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = https://github.com/acme/lib.git\n')
    });

    expect(exitCode).toBe(0);
    expect(commands.filter(({ name, args }) => name === "git" && args[0] === "submodule")).toEqual([
      {
        name: "git",
        args: ["submodule", "update", "--init", "--recursive", "--depth", "1"],
        gitConfig: ["", "", ""],
        allowedProtocols: "https",
        registryAuth: ""
      }
    ]);
    expect(logs).toContain("Fetching submodules\n");
  });

  it("leaves submodules alone for a commit without a .gitmodules", async () => {
    const { commands, logs } = await setup({});

    expect(commands.filter(({ name, args }) => name === "git" && args[0] === "submodule")).toEqual([]);
    expect(logs).not.toContain("Fetching submodules");
  });

  it("builds without the submodules it could not fetch and says so in the log", async () => {
    const { commands, exitCode, logs } = await setup({
      checkout: ({ sourceDir }) => writeFileSync(join(sourceDir, ".gitmodules"), ""),
      gitEnding: '[ "$1" = submodule ] && exit 128\nexit 0'
    });

    expect(exitCode).toBe(0);
    expect(logs).toContain("Some submodules could not be fetched, so the build continues without them.\nBuilds only fetch public submodules over https.\n");
    expect(creatorArgumentsOf(commands)).not.toEqual([]);
  });

  it("fails the build without running the lifecycle when the submodules take the source over its limit", async () => {
    const { commands, exitCode, log } = await setup({
      maxSourceKb: 64,
      checkout: ({ sourceDir }) => writeFileSync(join(sourceDir, ".gitmodules"), ""),
      gitEnding: '[ "$1" = submodule ] && head -c 131072 /dev/zero > lib.bin\nexit 0'
    });

    expect(exitCode).toBe(1);
    expect(log).toContain("Fetching submodules\nThe repository is larger than the source limit of 64 KB\n");
    expect(commands.filter(({ name }) => name === "timeout")).toEqual([]);
  });

  it("refuses a submodule that points at a local path instead of an https:// address", async () => {
    const { superproject, commitSha, secret } = createRepositoryWithLocalSubmodule();
    const { exitCode, logs, sourceDir } = await setup({ cloneUrl: superproject, commitSha, gitEnding: `exec "${pathOf("git")}" "$@"` });

    expect(exitCode).toBe(0);
    expect(logs).toMatch(/transport 'file' not allowed/);
    expect(logs).toContain("Some submodules could not be fetched, so the build continues without them.\n");
    expect(readFileSync(join(sourceDir, "README.md"), "utf8")).toBe("superproject\n");
    expect(existsSync(join(sourceDir, "lib", "secret.txt"))).toBe(false);
    expect(logs).not.toContain(secret);
  });

  async function setup(
    input: Partial<BuildRunnerInput> & { rawAppEnv?: string; checkout?: (paths: CheckoutPaths) => void; gitEnding?: string; creatorEnding?: string }
  ) {
    const { checkout, rawAppEnv, gitEnding = "exit 0", creatorEnding = "exit 0", ...runnerInput } = input;
    const workDir = mkdtempSync(join(tmpdir(), "build-runner-"));
    onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));
    const stateDir = join(workDir, "state");
    const sourceDir = join(stateDir, "source");
    mkdirSync(sourceDir, { recursive: true });
    checkout?.({ sourceDir, workDir });
    const { url, requests } = await startConsoleStub();
    const commandsFile = join(workDir, "commands");
    const binDir = join(workDir, "bin");
    mkdirSync(binDir);
    writeFileSync(commandsFile, "");
    writeRecordingStub({ binDir, name: "git", commandsFile, ending: gitEnding });
    writeRecordingStub({ binDir, name: "timeout", commandsFile, ending: creatorEnding });
    writeRecordingStub({ binDir, name: "curl", commandsFile, ending: `exec "${pathOf("curl")}" "$@"` });

    const runnerEnv = buildRunnerEnv(createScriptInput({ reportUrl: `${url}/v1/app-builds/build-1`, ...runnerInput }));

    const runner = spawn("sh", ["-c", BUILD_RUNNER_SCRIPT.replace("STATE=/tmp/console-build", `STATE=${stateDir}`)], {
      env: { ...runnerEnv, ...(rawAppEnv !== undefined && { CONSOLE_APP_ENV: rawAppEnv }), PATH: `${binDir}:${process.env.PATH}` },
      stdio: "ignore"
    });
    const [exitCode] = await once(runner, "close");

    const logs = requests
      .filter(({ path }) => path.includes("/logs"))
      .map(({ body }) => body)
      .join("");

    return {
      requests,
      commands: recordedCommandsOf(commandsFile),
      exitCode,
      log: readFileSync(join(stateDir, "build.log"), "utf8"),
      logs,
      state: stateDir,
      platformDir: join(stateDir, "platform"),
      sourceDir,
      workDir
    };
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

function writeLifecycleReport(imageSection: string, exitCode = 0): string {
  return [
    'for argument in "$@"; do',
    '  case "$argument" in',
    `    -report=*) printf '[image]\\n  tags = ["registry.example.com/apps/app-1:build-1"]\\n%s\\n' '${imageSection}' > "\${argument#-report=}" ;;`,
    "  esac",
    "done",
    `exit ${exitCode}`
  ].join("\n");
}

function writeRecordingStub({ binDir, name, commandsFile, ending }: { binDir: string; name: string; commandsFile: string; ending: string }) {
  const record = [
    `printf '%s\\037' "${name}"`,
    `for argument in "$@"; do printf '%s\\035' "$argument"; done`,
    `printf '\\037%s\\037%s\\037%s\\037%s\\037%s\\036' "\${GIT_CONFIG_COUNT-}" "\${GIT_CONFIG_KEY_0-}" "\${GIT_CONFIG_VALUE_0-}" "\${GIT_ALLOW_PROTOCOL-}" "\${CNB_REGISTRY_AUTH-}"`
  ].join("; ");
  writeFileSync(join(binDir, name), `#!/bin/sh\n{ ${record}; } >> "${commandsFile}"\n${ending}\n`);
  chmodSync(join(binDir, name), 0o755);
}

function recordedCommandsOf(commandsFile: string) {
  return readFileSync(commandsFile, "utf8")
    .split("\x1e")
    .filter(Boolean)
    .map(record => {
      const [name, args, gitConfigCount, gitConfigKey, gitConfigValue, allowedProtocols, registryAuth] = record.split("\x1f");

      return { name, args: args.split("\x1d").slice(0, -1), gitConfig: [gitConfigCount, gitConfigKey, gitConfigValue], allowedProtocols, registryAuth };
    });
}

function createRepositoryWithLocalSubmodule() {
  const workDir = mkdtempSync(join(tmpdir(), "build-runner-submodule-"));
  onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));
  const submodule = join(workDir, "local-lib");
  const superproject = join(workDir, "superproject");
  const secret = faker.string.alphanumeric(32);
  runGit(workDir, "init", "-q", submodule);
  writeFileSync(join(submodule, "secret.txt"), secret);
  runGit(submodule, "add", "secret.txt");
  runGit(submodule, "commit", "-q", "-m", "secret");
  runGit(workDir, "init", "-q", superproject);
  writeFileSync(join(superproject, "README.md"), "superproject\n");
  runGit(superproject, "add", "README.md");
  runGit(superproject, "-c", "protocol.file.allow=always", "submodule", "add", "-q", submodule, "lib");
  runGit(superproject, "commit", "-q", "-m", "add a submodule");

  return { superproject, commitSha: runGit(superproject, "rev-parse", "HEAD").trim(), secret };
}

function runGit(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com"
    }
  });

  if (result.status !== 0) throw new Error(result.stderr);

  return result.stdout;
}

type CheckoutPaths = { sourceDir: string; workDir: string };

function creatorArgumentsOf(commands: ReturnType<typeof recordedCommandsOf>): string[] {
  return commands.find(({ name, args }) => name === "timeout" && args[1] === "/cnb/lifecycle/creator")?.args ?? [];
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
    appEnv: {},
    keepAlive: false,
    ...overrides
  };
}
