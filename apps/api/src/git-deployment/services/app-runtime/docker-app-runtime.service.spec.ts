import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";

import { DockerAppRuntimeService, type DockerCli, dockerCliOver } from "./docker-app-runtime.service";

import { createApp } from "@test/seeders/git-deployment.seeder";

describe(dockerCliOver.name, () => {
  it("runs docker with the arguments and returns what it printed, trimmed", async () => {
    const exec = vi.fn(async () => ({ stdout: "  sha256:abc\n" }));

    const output = await dockerCliOver(exec)(["pull", "registry.example.com/app:1"]);

    expect(output).toBe("sha256:abc");
    expect(exec).toHaveBeenCalledWith("docker", ["pull", "registry.example.com/app:1"], { maxBuffer: 1024 * 1024, env: process.env });
  });

  it("runs docker with the given variables added to its own environment", async () => {
    const token = faker.string.alphanumeric(40);
    const exec = vi.fn(async () => ({ stdout: "" }));

    await dockerCliOver(exec)(["run", "--env", "CONSOLE_GIT_TOKEN", "builder"], { CONSOLE_GIT_TOKEN: token });

    expect(exec).toHaveBeenCalledWith("docker", ["run", "--env", "CONSOLE_GIT_TOKEN", "builder"], {
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CONSOLE_GIT_TOKEN: token }
    });
  });

  it("reports a failed command by its subcommand and what docker printed, leaving out the arguments", async () => {
    const token = faker.string.alphanumeric(40);
    const failure = Object.assign(new Error(`Command failed: docker run --env CONSOLE_GIT_TOKEN=${token} builder`), {
      stderr: "docker: Error response from daemon: Conflict. The container name is already in use.\n"
    });
    const exec = vi.fn(async () => {
      throw failure;
    });

    const error = await dockerCliOver(exec)(["run", "--env", `CONSOLE_GIT_TOKEN=${token}`, "builder"]).catch((thrown: Error) => thrown);

    expect(error).toMatchObject({ message: "docker run failed: docker: Error response from daemon: Conflict. The container name is already in use." });
  });

  it.each([
    { thrown: Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT", stderr: "" }), reason: "an error code", ending: "ENOENT" },
    { thrown: Object.assign(new Error("Command failed"), { code: 125, signal: null, stderr: "  \n" }), reason: "an exit code", ending: "125" },
    { thrown: Object.assign(new Error("Command failed"), { code: null, signal: "SIGKILL" }), reason: "a signal", ending: "SIGKILL" },
    { thrown: Object.assign(new Error("Command failed"), { code: 137, signal: "SIGKILL" }), reason: "an exit code and a signal", ending: "137 SIGKILL" },
    { thrown: new Error("docker run --env CONSOLE_GIT_TOKEN=secret"), reason: "nothing but a message", ending: "no output" },
    { thrown: null, reason: "nothing", ending: "no output" },
    { thrown: Object.assign(new Error("failed"), { stderr: Buffer.from("binary"), code: {} }), reason: "output that is not text", ending: "no output" }
  ])("reports how a failed command ended when docker printed nothing and threw $reason", async ({ thrown, ending }) => {
    const exec = vi.fn(async () => {
      throw thrown;
    });

    await expect(dockerCliOver(exec)(["rm", "--force", "console-app-1"])).rejects.toThrow(new Error(`docker rm failed: ${ending}`));
  });
});

describe(DockerAppRuntimeService.name, () => {
  it("lets a finished build exit", () => {
    const { service } = setup();

    expect(service.keepsFinishedBuildsAlive).toBe(false);
  });

  it("lets every build and release start, since local containers cost nothing", async () => {
    const { service, docker } = setup();

    await expect(service.assertCanStartBuild()).resolves.toBeUndefined();
    await expect(service.assertCanDeploy()).resolves.toBeUndefined();
    expect(docker).not.toHaveBeenCalled();
  });

  describe("startBuild", () => {
    it("runs the build script detached in a locked-down container named after the build, reaching host services under the host's name", async () => {
      const buildId = faker.string.uuid();
      const gitToken = faker.string.alphanumeric(40);
      const { service, docker } = setup();

      const buildRef = await service.startBuild(createApp(), {
        buildId,
        builderImage: "heroku/builder:24",
        script: "echo build",
        env: {
          CONSOLE_REPORT_URL: `http://localhost:3080/v1/app-builds/${buildId}`,
          CONSOLE_CLONE_URL: "http://localhost:8090/acme/web-shop.git?mirror=localhost:8091",
          CONSOLE_GIT_TOKEN: gitToken
        }
      });

      expect(buildRef).toBe(`console-build-${buildId}`);
      expect(docker).toHaveBeenCalledWith(
        [
          "run",
          "--detach",
          "--rm",
          "--name",
          `console-build-${buildId}`,
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--add-host",
          "host.docker.internal:host-gateway",
          "--env",
          "CONSOLE_REPORT_URL",
          "--env",
          "CONSOLE_CLONE_URL",
          "--env",
          "CONSOLE_GIT_TOKEN",
          "--entrypoint",
          "sh",
          "heroku/builder:24",
          "-c",
          "echo build"
        ],
        {
          CONSOLE_REPORT_URL: `http://host.docker.internal:3080/v1/app-builds/${buildId}`,
          CONSOLE_CLONE_URL: "http://host.docker.internal:8090/acme/web-shop.git?mirror=host.docker.internal:8091",
          CONSOLE_GIT_TOKEN: gitToken
        }
      );
    });

    it("hands the App's variables to the build through docker's environment, off its command line and unrewritten", async () => {
      const buildId = faker.string.uuid();
      const appEnv = `NPM_TOKEN:${Buffer.from("npm_secret").toString("base64")} NEXT_PUBLIC_API_URL:${Buffer.from("http://localhost:3000").toString("base64")}`;
      const { service, docker } = setup();

      await service.startBuild(createApp(), { buildId, builderImage: "heroku/builder:24", script: "echo build", env: { CONSOLE_APP_ENV: appEnv } });

      const [args, env] = docker.mock.lastCall!;
      expect(args.slice(args.indexOf("--env"), args.indexOf("--entrypoint"))).toEqual(["--env", "CONSOLE_APP_ENV"]);
      expect(args.join(" ")).not.toContain(appEnv);
      expect(env).toEqual({ CONSOLE_APP_ENV: appEnv });
    });

    it("hands the build its root directory through the environment, off the docker command line", async () => {
      const { service, docker } = setup();

      await service.startBuild(createApp(), {
        buildId: faker.string.uuid(),
        builderImage: "heroku/builder:24",
        script: "echo build",
        env: { CONSOLE_APP_DIR: "apps/$(id)" }
      });

      const [args, env] = docker.mock.calls[0];
      expect(args).toEqual(expect.arrayContaining(["--env", "CONSOLE_APP_DIR"]));
      expect(args.join(" ")).not.toContain("apps/$(id)");
      expect(env).toEqual({ CONSOLE_APP_DIR: "apps/$(id)" });
    });

    it("points the build's local addresses at the host but leaves its root directory as named", async () => {
      const { service, docker } = setup();

      await service.startBuild(createApp(), {
        buildId: faker.string.uuid(),
        builderImage: "heroku/builder:24",
        script: "echo build",
        env: { CONSOLE_REPORT_URL: "http://localhost:3080/v1/app-builds/1", CONSOLE_APP_DIR: "apps/localhost:3000" }
      });

      const [, env] = docker.mock.calls[0];
      expect(env).toEqual({ CONSOLE_REPORT_URL: "http://host.docker.internal:3080/v1/app-builds/1", CONSOLE_APP_DIR: "apps/localhost:3000" });
    });

    it("fails when docker cannot start the build container", async () => {
      const { service, docker } = setup();
      docker.mockRejectedValue(new Error("Unable to find image 'heroku/builder:24' locally"));

      await expect(
        service.startBuild(createApp(), { buildId: faker.string.uuid(), builderImage: "heroku/builder:24", script: "echo build", env: {} })
      ).rejects.toThrow("Unable to find image");
    });
  });

  describe("stopBuild", () => {
    it("force-removes the build container", async () => {
      const { service, docker } = setup();

      await service.stopBuild(createApp(), "console-build-1");

      expect(docker).toHaveBeenCalledWith(["rm", "--force", "console-build-1"]);
    });

    it("ignores a build container that is already gone", async () => {
      const { service, docker } = setup();
      docker.mockRejectedValue(new Error("No such container: console-build-1"));

      await expect(service.stopBuild(createApp(), "console-build-1")).resolves.toBeUndefined();
    });
  });

  describe("getBuildState", () => {
    it("reports a running build container as alive", async () => {
      const { service, docker } = setup();
      docker.mockResolvedValue("true");

      const state = await service.getBuildState(createApp(), "console-build-1");

      expect(state).toBe("alive");
      expect(docker).toHaveBeenCalledWith(["container", "inspect", "--format", "{{.State.Running}}", "console-build-1"]);
    });

    it("reports a build container that stopped running as gone", async () => {
      const { service, docker } = setup();
      docker.mockResolvedValue("false");

      expect(await service.getBuildState(createApp(), "console-build-1")).toBe("gone");
    });

    it("reports a build container that was removed as gone", async () => {
      const { service, docker } = setup();
      docker.mockRejectedValue(new Error("docker container failed: Error response from daemon: No such container: console-build-1"));

      expect(await service.getBuildState(createApp(), "console-build-1")).toBe("gone");
    });

    it("fails when docker cannot be asked about the build container", async () => {
      const { service, docker } = setup();
      docker.mockRejectedValue(new Error("docker container failed: Cannot connect to the Docker daemon"));

      await expect(service.getBuildState(createApp(), "console-build-1")).rejects.toThrow("Cannot connect to the Docker daemon");
    });
  });

  describe("deploy", () => {
    it("replaces the app container on the host port the previous one published, passing the port as PORT", async () => {
      const app = createApp({ port: 3000, env: { NODE_ENV: "production" } });
      const image = `localhost:5000/apps/${app.id}@sha256:abc`;
      const { service, docker } = setup({ published: "0.0.0.0:32768\n[::]:32769" });

      const deploymentRef = await service.deploy(app, { image });

      expect(deploymentRef).toBe(`console-app-${app.id}`);
      expect(docker.mock.calls).toEqual([
        [["port", `console-app-${app.id}`, "3000/tcp"]],
        [["pull", image]],
        [["rm", "--force", `console-app-${app.id}`]],
        [["run", "--detach", "--name", `console-app-${app.id}`, "--publish", "32768:3000", "--env", "NODE_ENV=production", "--env", "PORT=3000", image]]
      ]);
    });

    it("publishes the first container of an app on a free host port", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker } = setup({ published: undefined });

      await service.deploy(app, { image: "localhost:5000/apps/x@sha256:abc" });

      expect(publishedHostPortOf(docker)).toBeGreaterThan(0);
    });

    it("publishes on a free host port when docker answers with no usable port", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker } = setup({ published: "0.0.0.0:0" });

      await service.deploy(app, { image: "localhost:5000/apps/x@sha256:abc" });

      expect(publishedHostPortOf(docker)).toBeGreaterThan(0);
    });

    it("leaves the running container alone when the image cannot be pulled", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker } = setup({ published: "0.0.0.0:32768", failingCommands: ["pull"] });

      await expect(service.deploy(app, { image: "localhost:5000/apps/x@sha256:abc" })).rejects.toThrow("docker pull failed");
      expect(docker).not.toHaveBeenCalledWith(["rm", "--force", `console-app-${app.id}`]);
    });

    it("keeps the previous container and starts nothing when it cannot be removed", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker } = setup({ published: "0.0.0.0:32768", failingCommands: ["rm"] });

      await expect(service.deploy(app, { image: "localhost:5000/apps/x@sha256:abc" })).rejects.toThrow("docker rm failed");
      expect(docker).not.toHaveBeenCalledWith(expect.arrayContaining(["run"]));
    });

    it("starts the app even when there is no previous container to remove", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker } = setup({ published: "0.0.0.0:32768", missingContainer: true });

      await service.deploy(app, { image: "localhost:5000/apps/x@sha256:abc" });

      expect(docker).toHaveBeenLastCalledWith(expect.arrayContaining(["run", "32768:3000"]));
    });
  });

  describe("updatePullCredentials", () => {
    it("has nothing to write, since a local App pulls without credentials", async () => {
      const { service, docker } = setup();

      expect(await service.updatePullCredentials()).toBe(false);
      expect(docker).not.toHaveBeenCalled();
    });
  });

  describe("isDeploymentOpen", () => {
    it("reports a local container as open without asking Docker, since no chain can close it", async () => {
      const { service, docker } = setup();

      expect(await service.isDeploymentOpen()).toBe(true);
      expect(docker).not.toHaveBeenCalled();
    });
  });

  describe("getStatus", () => {
    it("reports an app whose container publishes no port as gone", async () => {
      const { service, fetch } = setup({ published: undefined });

      const status = await service.getStatus(createApp());

      expect(status).toEqual({ state: "gone" });
      expect(fetch).not.toHaveBeenCalled();
    });

    it("reports an app whose published port docker cannot read as gone", async () => {
      const { service } = setup({ published: "no port here" });

      const status = await service.getStatus(createApp());

      expect(status).toEqual({ state: "gone" });
    });

    it("reports an app that answers HTTP on its first published address as ready there", async () => {
      const app = createApp({ port: 3000 });
      const { service, docker, fetch } = setup({ published: "0.0.0.0:32768\n[::]:32769" });
      fetch.mockResolvedValue(new Response("ok"));

      const status = await service.getStatus(app);

      expect(status).toEqual({ state: "ready", url: "http://localhost:32768" });
      expect(docker).toHaveBeenCalledWith(["port", `console-app-${app.id}`, "3000/tcp"]);
      expect(fetch).toHaveBeenCalledWith("http://localhost:32768", { signal: expect.any(AbortSignal) });
    });

    it("reports an app that does not answer HTTP yet as pending", async () => {
      const { service } = setup({ published: "0.0.0.0:32768" });

      const status = await service.getStatus(createApp());

      expect(status).toEqual({ state: "pending" });
    });
  });

  describe("remove", () => {
    it("force-removes the app container", async () => {
      const app = createApp();
      const { service, docker } = setup();

      await service.remove(app);

      expect(docker).toHaveBeenCalledWith(["rm", "--force", `console-app-${app.id}`]);
    });

    it("ignores an app container that is already gone", async () => {
      const { service } = setup({ missingContainer: true });

      await expect(service.remove(createApp())).resolves.toBeUndefined();
    });

    it("fails when the app container cannot be removed, so the app is kept", async () => {
      const { service } = setup({ failingCommands: ["rm"] });

      await expect(service.remove(createApp())).rejects.toThrow("docker rm failed");
    });

    it("fails when docker throws something other than an error", async () => {
      const { service, docker } = setup();
      docker.mockRejectedValue("No such container");

      await expect(service.remove(createApp())).rejects.toBe("No such container");
    });
  });

  function setup(input: { published?: string; failingCommands?: string[]; missingContainer?: boolean } = {}) {
    const docker = vi.fn<DockerCli>(async ([command, , name]) => {
      if (input.failingCommands?.includes(command)) throw new Error(`docker ${command} failed`);
      if (input.missingContainer && command === "rm")
        throw new Error(`Command failed: docker rm --force ${name}\nError response from daemon: No such container: ${name}`);
      if (command !== "port") return "";
      if (input.published === undefined) throw new Error("no public port published");
      return input.published;
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    onTestFinished(() => {
      fetch.mockRestore();
    });

    const service = new DockerAppRuntimeService(docker);

    return { service, docker, fetch };
  }
});

function publishedHostPortOf(docker: ReturnType<typeof vi.fn<DockerCli>>): number {
  const [runArgs] = docker.mock.lastCall!;
  const [hostPort, containerPort] = runArgs[runArgs.indexOf("--publish") + 1].split(":");

  expect(containerPort).toBe("3000");

  return Number(hostPort);
}
