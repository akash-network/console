import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { envSchema } from "@src/git-deployment/config/env.config";
import { mintRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import type { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import type { RegistryCredentialRepository } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import type { AppRuntime } from "@src/git-deployment/services/app-runtime/app-runtime";
import type { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";
import { BUILD_CREDENTIAL_GRACE_MS, REGISTRY_REALM_CHALLENGE, RegistryRealmService } from "./registry-realm.service";

import { createApp, createAppBuild, createRegistryCredential } from "@test/seeders/git-deployment.seeder";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const ISSUED_AT = new Date("2026-12-15T12:00:00.000Z");
const HOST = "registry.example.com";
const RUN_IMAGE = `${HOST}/base/heroku-24:24`;
const BUILD_TIMEOUT_MINUTES = 30;
const APP_ID = "app-1";
const PRODUCTION_DSEQ = "1234567";
const REFUSED = { status: 401, message: "Invalid registry credentials", headers: { "WWW-Authenticate": REGISTRY_REALM_CHALLENGE } };

describe(RegistryRealmService.name, () => {
  describe("exchange", () => {
    it("answers a 503 without reading anything when token auth is not configured", async () => {
      const { service, appBuildRepository, registryCredentialRepository } = setup({ tokenAuthConfigured: false });

      await expect(service.exchange({ authorization: basic("pusher", "hunter2"), scopes: [] })).rejects.toMatchObject({
        status: 503,
        message: "The image registry of this Console environment does not use token auth",
        errorCode: "registry_token_auth_not_configured"
      });
      expect(appBuildRepository.findById).not.toHaveBeenCalled();
      expect(registryCredentialRepository.findById).not.toHaveBeenCalled();
    });

    describe("with the operator credential", () => {
      it("grants push and pull on the base repositories requested and nothing on any App, and answers in the registry's token format", async () => {
        const { service, registryTokenService } = setup({});

        const response = await service.exchange({
          authorization: basic("pusher", "hunter2"),
          scopes: ["repository:apps/app-1:push,pull", "repository:base/heroku-24:push,pull", "repository:other/x:pull", "registry:catalog:*"]
        });

        expect(response).toEqual({ token: "signed-token", access_token: "signed-token", expires_in: 300, issued_at: "2026-12-15T12:00:00.000Z" });
        expect(registryTokenService.sign).toHaveBeenCalledWith({
          subject: "pusher",
          access: [{ type: "repository", name: "base/heroku-24", actions: ["pull", "push"] }],
          notAfter: undefined
        });
      });

      it("accepts a password holding a colon and an auth scheme in any case", async () => {
        const { service } = setup({ operatorPassword: "hun:ter2" });

        await expect(service.exchange({ authorization: basic("pusher", "hun:ter2", "BASIC"), scopes: [] })).resolves.toMatchObject({ token: "signed-token" });
      });

      it("accepts more than one space between the scheme and the credentials", async () => {
        const { service } = setup({});

        await expect(service.exchange({ authorization: basic("pusher", "hunter2", "Basic  "), scopes: [] })).resolves.toMatchObject({ token: "signed-token" });
      });

      it.each(["build_robot", "pull_robot"])("accepts an operator username that starts like a scoped one: %s", async operatorUsername => {
        const { service, registryTokenService } = setup({ operatorUsername });

        await expect(service.exchange({ authorization: basic(operatorUsername, "hunter2"), scopes: [] })).resolves.toMatchObject({ token: "signed-token" });
        expect(registryTokenService.sign).toHaveBeenCalledWith({ subject: operatorUsername, access: [], notAfter: undefined });
      });

      it("refuses another password for the operator username", async () => {
        const { service, logger, createLogger, registryTokenService } = setup({});

        await expect(service.exchange({ authorization: basic("pusher", "hunter3"), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(registryTokenService.sign).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "unknown_credentials", kind: "operator", id: undefined });
        expect(createLogger).toHaveBeenCalledWith({ context: "RegistryRealmService" });
      });

      it("refuses another username with the operator password", async () => {
        const { service, logger } = setup({});

        await expect(service.exchange({ authorization: basic("admin", "hunter2"), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "unknown_credentials", kind: "unknown", id: undefined });
      });

      it.each([
        { operatorUsername: "", operatorPassword: "" },
        { operatorUsername: "pusher", operatorPassword: "" },
        { operatorUsername: "", operatorPassword: "hunter2" }
      ])("refuses every Basic credential when the operator credential is not set in full: %o", async operator => {
        const { service } = setup(operator);

        await expect(service.exchange({ authorization: basic(operator.operatorUsername, operator.operatorPassword), scopes: [] })).rejects.toMatchObject(
          REFUSED
        );
        await expect(service.exchange({ authorization: basic("pusher", "hunter2"), scopes: [] })).rejects.toMatchObject(REFUSED);
      });
    });

    it.each([
      { case: "no authorization", authorization: undefined },
      { case: "a bearer token", authorization: "Bearer signed-token" },
      { case: "the operator credential under another scheme", authorization: basic("pusher", "hunter2", "Bearer") },
      { case: "a Basic scheme without credentials", authorization: "Basic" },
      { case: "a scheme that only ends in Basic", authorization: basic("pusher", "hunter2", "XBasic") },
      { case: "Basic credentials followed by more text", authorization: `${basic("pusher", "hunter2")} extra` },
      { case: "Basic credentials without a colon", authorization: `Basic ${Buffer.from("pusher").toString("base64")}` },
      { case: "Basic credentials without a username", authorization: `Basic ${Buffer.from(":hunter2").toString("base64")}` }
    ])("refuses $case", async ({ authorization }) => {
      const { service, logger } = setup({});

      await expect(service.exchange({ authorization, scopes: [] })).rejects.toMatchObject(REFUSED);
      expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "no_basic_credentials", kind: "unknown", id: undefined });
    });

    describe("with a build credential", () => {
      it("grants push and pull on the build's App and pull on the run image, and nothing on another App, until the build's credential ends", async () => {
        const { service, registryTokenService, appBuildRepository, seedBuild } = setup({});
        const startedAt = new Date(NOW.getTime() - 60_000);
        const { build, secret } = seedBuild({ startedAt });

        await service.exchange({
          authorization: basic(`build_${build.id}`, secret),
          scopes: ["repository:apps/app-1:push,pull", "repository:base/heroku-24:push,pull", "repository:apps/app-2:pull"]
        });

        expect(appBuildRepository.findById).toHaveBeenCalledWith(build.id);
        expect(registryTokenService.sign).toHaveBeenCalledWith({
          subject: `build_${build.id}`,
          access: [
            { type: "repository", name: "apps/app-1", actions: ["pull", "push"] },
            { type: "repository", name: "base/heroku-24", actions: ["pull"] }
          ],
          notAfter: new Date(startedAt.getTime() + BUILD_TIMEOUT_MINUTES * 60_000 + BUILD_CREDENTIAL_GRACE_MS)
        });
      });

      it.each([
        { case: "unset", runImage: undefined },
        { case: "in another registry", runImage: "docker.io/heroku/heroku:24" },
        { case: "in another registry whose host is as long as this one's", runImage: "registry.example.org/base/heroku-24:24" },
        { case: "in a registry whose host only starts like this one's", runImage: `${HOST}.evil.test/base/heroku-24:24` }
      ])("grants nothing beyond the App when the run image is $case", async ({ runImage }) => {
        const { service, registryTokenService, seedBuild } = setup({ runImage: runImage ?? "" });
        const { build, secret } = seedBuild({});

        await service.exchange({
          authorization: basic(`build_${build.id}`, secret),
          scopes: ["repository:apps/app-1:pull", "repository:heroku/heroku:pull", "repository:base/heroku-24:pull"]
        });

        expect(registryTokenService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ access: [{ type: "repository", name: "apps/app-1", actions: ["pull"] }] })
        );
      });

      it.each([`${HOST}/base/heroku-24@sha256:${"a".repeat(64)}`, `${HOST}/base/heroku-24:24@sha256:${"a".repeat(64)}`, `${HOST}/base/heroku-24`])(
        "grants pull on the run image's repository when it is named %s",
        async runImage => {
          const { service, registryTokenService, seedBuild } = setup({ runImage });
          const { build, secret } = seedBuild({});

          await service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: ["repository:base/heroku-24:pull"] });

          expect(registryTokenService.sign).toHaveBeenCalledWith(
            expect.objectContaining({ access: [{ type: "repository", name: "base/heroku-24", actions: ["pull"] }] })
          );
        }
      );

      it("grants pull on the run image of a registry served on a port", async () => {
        const { service, registryTokenService, seedBuild } = setup({ host: "localhost:5000", runImage: "localhost:5000/base/heroku-24:24" });
        const { build, secret } = seedBuild({});

        await service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: ["repository:base/heroku-24:pull"] });

        expect(registryTokenService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ access: [{ type: "repository", name: "base/heroku-24", actions: ["pull"] }] })
        );
      });

      it("accepts the credential up to the build's time limit plus the grace period", async () => {
        const { service, seedBuild } = setup({});
        const { build, secret } = seedBuild({ startedAt: new Date(NOW.getTime() - BUILD_TIMEOUT_MINUTES * 60_000 - BUILD_CREDENTIAL_GRACE_MS) });

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: [] })).resolves.toMatchObject({ token: "signed-token" });
      });

      it("refuses the credential once the build's time limit plus the grace period has passed", async () => {
        const { service, logger, seedBuild } = setup({});
        const { build, secret } = seedBuild({ startedAt: new Date(NOW.getTime() - BUILD_TIMEOUT_MINUTES * 60_000 - BUILD_CREDENTIAL_GRACE_MS - 1) });

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "build_time_limit_passed", kind: "build", id: build.id });
      });

      it.each(["queued", "deploying", "ready", "failed", "cancelled"] as const)("refuses the credential of a build that is %s", async status => {
        const { service, logger, seedBuild } = setup({});
        const { build, secret } = seedBuild({ status });

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "build_not_building", kind: "build", id: build.id });
      });

      it("refuses the credential of a build with no start time", async () => {
        const { service, seedBuild } = setup({});
        const { build, secret } = seedBuild({ startedAt: null });

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
      });

      it("refuses another build's secret", async () => {
        const { service, logger, seedBuild } = setup({});
        const { build } = seedBuild({});
        const { secret: otherSecret } = seedBuild({});

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, otherSecret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "unknown_credentials", kind: "build", id: build.id });
      });

      it("refuses a build that has no registry secret", async () => {
        const { service, seedBuild } = setup({});
        const { build } = seedBuild({ registrySecretHash: null });

        await expect(service.exchange({ authorization: basic(`build_${build.id}`, ""), scopes: [] })).rejects.toMatchObject(REFUSED);
      });

      it("refuses an unknown build", async () => {
        const { service } = setup({});

        await expect(service.exchange({ authorization: basic(`build_${faker.string.uuid()}`, "secret"), scopes: [] })).rejects.toMatchObject(REFUSED);
      });

      it.each(["build_", "build_not-a-uuid", `build_${faker.string.uuid()}x`, `build_${faker.string.uuid().toUpperCase()}`])(
        "refuses the username %s without reading the database",
        async username => {
          const { service, logger, appBuildRepository } = setup({});

          await expect(service.exchange({ authorization: basic(username, "secret"), scopes: [] })).rejects.toMatchObject(REFUSED);
          expect(appBuildRepository.findById).not.toHaveBeenCalled();
          expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "malformed_username", kind: "build", id: undefined });
        }
      );
    });

    describe("with an App's pull credential", () => {
      it("grants only pull on the credential's App", async () => {
        const { service, registryTokenService, registryCredentialRepository, seedCredential } = setup({});
        const { credential, secret } = seedCredential({});

        await service.exchange({
          authorization: basic(`pull_${credential.id}`, secret),
          scopes: ["repository:apps/app-1:push,pull", "repository:base/heroku-24:pull", "repository:apps/app-2:pull"]
        });

        expect(registryCredentialRepository.findById).toHaveBeenCalledWith(credential.id);
        expect(registryTokenService.sign).toHaveBeenCalledWith({
          subject: `pull_${credential.id}`,
          access: [{ type: "repository", name: "apps/app-1", actions: ["pull"] }],
          notAfter: undefined
        });
      });

      it("grants pull while the App's production deployment is open, read as the App's owner", async () => {
        const { service, registryTokenService, appRepository, runtime, registryCredentialRepository, seedCredential } = setup({});
        const { credential, secret, app } = seedCredential({});

        await service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: ["repository:apps/app-1:pull"] });

        expect(appRepository.unscoped).toHaveBeenCalledWith("git-deployment-registry-realm");
        expect(appRepository.findById).toHaveBeenCalledWith(APP_ID);
        expect(runtime.isDeploymentOpen).toHaveBeenCalledWith(app, PRODUCTION_DSEQ);
        expect(registryCredentialRepository.revoke).not.toHaveBeenCalled();
        expect(registryTokenService.sign).toHaveBeenCalledWith(expect.objectContaining({ subject: `pull_${credential.id}` }));
      });

      it("refuses the credential and revokes it once the App's production deployment has closed", async () => {
        const { service, logger, runtime, registryCredentialRepository, registryTokenService, seedCredential } = setup({});
        const { credential, secret } = seedCredential({});
        runtime.isDeploymentOpen.mockResolvedValue(false);

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(registryCredentialRepository.revoke).toHaveBeenCalledWith(credential.id);
        expect(registryTokenService.sign).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "deployment_closed", kind: "pull", id: credential.id });
      });

      it("refuses a credential the App has not recorded yet while its production deployment is closed, without revoking it", async () => {
        const { service, logger, runtime, registryCredentialRepository, seedCredential } = setup({});
        const { credential, secret } = seedCredential({}, { registryCredentialId: faker.string.uuid() });
        runtime.isDeploymentOpen.mockResolvedValue(false);

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(registryCredentialRepository.revoke).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "deployment_closed", kind: "pull", id: credential.id });
      });

      it("refuses the credential of an App that has no production deployment, without asking the runtime", async () => {
        const { service, logger, runtime, registryCredentialRepository, seedCredential } = setup({});
        const { credential, secret } = seedCredential({}, { productionDeploymentRef: null });

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(runtime.isDeploymentOpen).not.toHaveBeenCalled();
        expect(registryCredentialRepository.revoke).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "no_production_deployment", kind: "pull", id: credential.id });
      });

      it("refuses the credential of an App that no longer exists", async () => {
        const { service, logger, appRepository, runtime, seedCredential } = setup({});
        const { credential, secret } = seedCredential({});
        appRepository.findById.mockResolvedValue(undefined);

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(runtime.isDeploymentOpen).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "app_gone", kind: "pull", id: credential.id });
      });

      it("refuses a revoked credential without reading its App", async () => {
        const { service, logger, appRepository, seedCredential } = setup({});
        const { credential, secret } = seedCredential({ revokedAt: new Date() });

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, secret), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(appRepository.findById).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "credential_revoked", kind: "pull", id: credential.id });
      });

      it("refuses another credential's secret without reading its App", async () => {
        const { service, logger, appRepository, seedCredential } = setup({});
        const { credential } = seedCredential({});

        await expect(service.exchange({ authorization: basic(`pull_${credential.id}`, mintRegistrySecret().secret), scopes: [] })).rejects.toMatchObject(
          REFUSED
        );
        expect(appRepository.findById).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ event: "REGISTRY_TOKEN_REFUSED", reason: "unknown_credentials", kind: "pull", id: credential.id });
      });

      it("refuses an unknown credential", async () => {
        const { service } = setup({});

        await expect(service.exchange({ authorization: basic(`pull_${faker.string.uuid()}`, "secret"), scopes: [] })).rejects.toMatchObject(REFUSED);
      });

      it("refuses a malformed credential id without reading the database", async () => {
        const { service, registryCredentialRepository } = setup({});

        await expect(service.exchange({ authorization: basic("pull_1", "secret"), scopes: [] })).rejects.toMatchObject(REFUSED);
        expect(registryCredentialRepository.findById).not.toHaveBeenCalled();
      });
    });
  });

  function basic(username: string, password: string, scheme = "Basic") {
    return `${scheme} ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  }

  function setup(input: { tokenAuthConfigured?: boolean; operatorUsername?: string; operatorPassword?: string; host?: string; runImage?: string }) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_HOST: input.host ?? HOST,
      GIT_DEPLOYMENTS_REGISTRY_OPERATOR_USERNAME: input.operatorUsername ?? "pusher",
      GIT_DEPLOYMENTS_REGISTRY_OPERATOR_PASSWORD: input.operatorPassword ?? "hunter2",
      GIT_DEPLOYMENTS_RUN_IMAGE: input.runImage ?? RUN_IMAGE,
      GIT_DEPLOYMENTS_BUILD_TIMEOUT_MINUTES: String(BUILD_TIMEOUT_MINUTES)
    });
    const registryTokenService = mock<RegistryTokenService>({ isConfigured: input.tokenAuthConfigured ?? true });
    registryTokenService.sign.mockResolvedValue({ token: "signed-token", expiresIn: 300, issuedAt: ISSUED_AT });
    const appBuildRepository = mock<AppBuildRepository>();
    const registryCredentialRepository = mock<RegistryCredentialRepository>();
    const builds = new Map<string, ReturnType<typeof createAppBuild>>();
    const credentials = new Map<string, ReturnType<typeof createRegistryCredential>>();
    appBuildRepository.findById.mockImplementation(async id => builds.get(id));
    registryCredentialRepository.findById.mockImplementation(async id => credentials.get(id));
    const apps = new Map<string, ReturnType<typeof createApp>>();
    const appRepository = mock<AppRepository>();
    appRepository.unscoped.mockReturnValue(appRepository);
    appRepository.findById.mockImplementation(async id => apps.get(id));
    const runtime = mock<AppRuntime>();
    runtime.isDeploymentOpen.mockResolvedValue(true);
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new RegistryRealmService(
      config,
      registryTokenService,
      appBuildRepository,
      registryCredentialRepository,
      appRepository,
      runtime,
      createLogger
    );

    function seedBuild(overrides: Partial<ReturnType<typeof createAppBuild>>) {
      const { secret, hash } = mintRegistrySecret();
      const build = createAppBuild({ appId: "app-1", status: "building", startedAt: new Date(NOW.getTime() - 60_000), registrySecretHash: hash, ...overrides });
      builds.set(build.id, build);

      return { build, secret };
    }

    function seedCredential(overrides: Partial<ReturnType<typeof createRegistryCredential>>, appOverrides: Partial<ReturnType<typeof createApp>> = {}) {
      const { secret, hash } = mintRegistrySecret();
      const credential = createRegistryCredential({ appId: APP_ID, secretHash: hash, ...overrides });
      const app = createApp({ id: APP_ID, productionDeploymentRef: PRODUCTION_DSEQ, registryCredentialId: credential.id, ...appOverrides });
      credentials.set(credential.id, credential);
      apps.set(app.id, app);

      return { credential, secret, app };
    }

    return {
      service,
      registryTokenService,
      appBuildRepository,
      registryCredentialRepository,
      appRepository,
      runtime,
      logger,
      createLogger,
      seedBuild,
      seedCredential
    };
  }
});
