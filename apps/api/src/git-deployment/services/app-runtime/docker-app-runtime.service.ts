import { execFile } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { promisify } from "node:util";
import { container, inject, type InjectionToken, singleton } from "tsyringe";

import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";
import type { AppRelease, AppRuntime, AppRuntimeStatus, BuildRun, BuildState } from "./app-runtime";

export type DockerCli = (args: string[], env?: Record<string, string>) => Promise<string>;

type DockerExec = (file: string, args: string[], options: { maxBuffer: number; env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>;

/** A failed command's own message repeats its arguments, which carry tokens and registry passwords, so only what Docker printed, or how it ended, is passed on. */
export function dockerCliOver(exec: DockerExec): DockerCli {
  return async (args, env = {}) => {
    const outcome = await exec("docker", args, { maxBuffer: 1024 * 1024, env: { ...process.env, ...env } }).then(
      ({ stdout }) => ({ stdout }),
      (error: unknown) => ({ printed: printedBy(error) })
    );

    if ("printed" in outcome) throw new Error(`docker ${args[0]} failed: ${outcome.printed}`);

    return outcome.stdout.trim();
  };
}

function printedBy(error: unknown): string {
  const { stderr, code, signal } = (error ?? {}) as { stderr?: unknown; code?: unknown; signal?: unknown };
  const printed = typeof stderr === "string" ? stderr.trim() : "";
  const ending = [code, signal].filter(part => typeof part === "string" || typeof part === "number").join(" ");

  return printed || ending || "no output";
}

export const DOCKER_CLI = Symbol("DOCKER_CLI") as InjectionToken<DockerCli>;
container.register(DOCKER_CLI, { useValue: dockerCliOver(promisify(execFile)) });

const READINESS_PROBE_TIMEOUT_MS = 2_000;

/**
 * Runs builds and Apps as containers on the local Docker daemon, with the same build script and the same registry flow as a lease.
 * It exists so the whole Git-to-running-app path can be developed and tested without a chain, and is never selected in a deployed environment.
 */
@singleton()
export class DockerAppRuntimeService implements AppRuntime {
  readonly keepsFinishedBuildsAlive = false;

  constructor(@inject(DOCKER_CLI) private readonly docker: DockerCli) {}

  async assertCanStartBuild(): Promise<void> {}

  /** Docker reads each build variable's value from its own environment, so the build's tokens never reach its command line. */
  async startBuild(_app: AppOutput, { buildId, builderImage, script, env }: BuildRun): Promise<string> {
    const name = `console-build-${buildId}`;
    const buildEnv = reachableFromContainer(env);

    await this.docker(
      [
        "run",
        "--detach",
        "--rm",
        "--name",
        name,
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--add-host",
        "host.docker.internal:host-gateway",
        ...Object.keys(buildEnv).flatMap(variable => ["--env", variable]),
        "--entrypoint",
        "sh",
        builderImage,
        "-c",
        script
      ],
      buildEnv
    );

    return name;
  }

  async stopBuild(_app: AppOutput, buildRef: string): Promise<void> {
    await this.#removeContainer(buildRef);
  }

  async getBuildState(_app: AppOutput, buildRef: string): Promise<BuildState> {
    try {
      const running = await this.docker(["container", "inspect", "--format", "{{.State.Running}}", buildRef]);

      return running === "true" ? "alive" : "gone";
    } catch (error) {
      if (isMissingContainer(error)) return "gone";

      throw error;
    }
  }

  async assertCanDeploy(): Promise<void> {}

  /** The image is pulled before the running container is removed, so a release that cannot be pulled leaves the App as it was; the replacement keeps the host port. */
  async deploy(app: AppOutput, { image }: AppRelease): Promise<string> {
    const name = containerNameOf(app);
    const hostPort = (await this.#findHostPort(app)) ?? (await findFreePort());

    await this.docker(["pull", image]);
    await this.#removeContainer(name);
    await this.docker([
      "run",
      "--detach",
      "--name",
      name,
      "--publish",
      `${hostPort}:${app.port}`,
      ...envFlagsOf({ ...app.env, PORT: String(app.port) }),
      image
    ]);

    return name;
  }

  /** A local App pulls from a registry without credentials, so it has none to replace. */
  async updatePullCredentials(): Promise<boolean> {
    return false;
  }

  /** A local container has no chain deployment that could close under it. */
  async isDeploymentOpen(): Promise<boolean> {
    return true;
  }

  async getStatus(app: AppOutput): Promise<AppRuntimeStatus> {
    const hostPort = await this.#findHostPort(app);

    if (!hostPort) return { state: "gone" };

    const url = `http://localhost:${hostPort}`;

    return (await answersHttp(url)) ? { state: "ready", url } : { state: "pending" };
  }

  async remove(app: AppOutput): Promise<void> {
    await this.#removeContainer(containerNameOf(app));
  }

  async #findHostPort(app: AppOutput): Promise<number | undefined> {
    try {
      const published = await this.docker(["port", containerNameOf(app), `${app.port}/tcp`]);
      const port = Number(published.split("\n")[0].split(":").pop());

      return Number.isInteger(port) && port > 0 ? port : undefined;
    } catch {
      return undefined;
    }
  }

  async #removeContainer(name: string): Promise<void> {
    try {
      await this.docker(["rm", "--force", name]);
    } catch (error) {
      if (!isMissingContainer(error)) throw error;
    }
  }
}

/** A build runs in a container while the registry, the API and the Git server of a local setup listen on the host, which a container reaches under another name. */
const VERBATIM_BUILD_VARIABLES = new Set(["CONSOLE_APP_DIR"]);

function reachableFromContainer(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name, VERBATIM_BUILD_VARIABLES.has(name) ? value : value.replaceAll("localhost:", "host.docker.internal:")])
  );
}

function isMissingContainer(error: unknown): boolean {
  return error instanceof Error && error.message.includes("No such container");
}

function containerNameOf(app: AppOutput): string {
  return `console-app-${app.id}`;
}

function envFlagsOf(env: Record<string, string>): string[] {
  return Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
}

async function answersHttp(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(READINESS_PROBE_TIMEOUT_MS) });

    return true;
  } catch {
    return false;
  }
}

async function findFreePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");

  return port;
}
