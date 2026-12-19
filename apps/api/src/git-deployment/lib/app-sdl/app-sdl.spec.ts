import { describe, expect, it } from "bun:test";

import { appDeploymentSdl, buildLeaseSdl } from "./app-sdl";

describe(buildLeaseSdl.name, () => {
  it("returns a build service that runs the script, names the one port providers require and only goes to audited providers", () => {
    const sdl = buildLeaseSdl({
      image: "heroku/builder:24",
      script: "echo build",
      env: { CONSOLE_COMMIT: "abc123", CONSOLE_GIT_TOKEN: "" },
      resources: { cpu: 2, memory: "4Gi", storage: "20Gi" },
      auditors: ["akash1auditor1", "akash1auditor2"]
    });

    expect(sdl).toStrictEqual({
      version: "2.0",
      services: {
        build: {
          image: "heroku/builder:24",
          command: ["sh", "-c"],
          args: ["echo build"],
          env: ["CONSOLE_COMMIT=abc123", "CONSOLE_GIT_TOKEN="],
          expose: [{ port: 8080, as: 80, to: [{ global: true }] }]
        }
      },
      profiles: {
        compute: { build: { resources: { cpu: { units: 2 }, memory: { size: "4Gi" }, storage: { size: "20Gi" } } } },
        placement: {
          dcloud: {
            signedBy: { anyOf: ["akash1auditor1", "akash1auditor2"] },
            pricing: { build: { denom: "uact", amount: 100_000 } }
          }
        }
      },
      deployment: { build: { dcloud: { profile: "build", count: 1 } } }
    });
  });
});

describe(appDeploymentSdl.name, () => {
  it("returns an app service listening on its port, published globally on port 80", () => {
    const sdl = appDeploymentSdl({
      image: "registry.example.com/apps/app-1@sha256:abc",
      env: { NODE_ENV: "production" },
      port: 3000,
      resources: { cpu: 0.5, memory: "512Mi", storage: "1Gi" }
    });

    expect(sdl).toStrictEqual({
      version: "2.0",
      services: {
        app: {
          image: "registry.example.com/apps/app-1@sha256:abc",
          env: ["NODE_ENV=production", "PORT=3000"],
          expose: [{ port: 3000, as: 80, to: [{ global: true }] }]
        }
      },
      profiles: {
        compute: { app: { resources: { cpu: { units: 0.5 }, memory: { size: "512Mi" }, storage: { size: "1Gi" } } } },
        placement: { dcloud: { pricing: { app: { denom: "uact", amount: 100_000 } } } }
      },
      deployment: { app: { dcloud: { profile: "app", count: 1 } } }
    });
  });

  it("returns the registry credentials the provider pulls the image with", () => {
    const credentials = { host: "registry.example.com", username: "puller", password: "s3cret" };

    const sdl = appDeploymentSdl({
      image: "registry.example.com/apps/app-1@sha256:abc",
      credentials,
      env: {},
      port: 8080,
      resources: { cpu: 1, memory: "1Gi", storage: "2Gi" }
    });

    expect(sdl.services.app).toStrictEqual({
      image: "registry.example.com/apps/app-1@sha256:abc",
      credentials: { host: "registry.example.com", username: "puller", password: "s3cret" },
      env: ["PORT=8080"],
      expose: [{ port: 8080, as: 80, to: [{ global: true }] }]
    });
  });

  it("returns the port buildpacks hand the app even when the app's env sets another", () => {
    const sdl = appDeploymentSdl({
      image: "registry.example.com/apps/app-1@sha256:abc",
      env: { PORT: "9999" },
      port: 3000,
      resources: { cpu: 1, memory: "1Gi", storage: "2Gi" }
    });

    expect(sdl.services.app.env).toEqual(["PORT=3000"]);
  });
});
