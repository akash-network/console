import { describe, expect, it } from "vitest";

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
