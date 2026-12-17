import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { TxService } from "@src/core/services/tx/tx.service";
import { envSchema } from "@src/git-deployment/config/env.config";
import { matchesRegistrySecret } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { AppBuildRepository } from "@src/git-deployment/repositories/app-build/app-build.repository";
import { RegistryCredentialRepository } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import { ImageRegistryService } from "@src/git-deployment/services/image-registry/image-registry.service";
import type { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";
import { PullCredentialRotationService } from "./pull-credential-rotation.service";

import { seedApp, seedAppBuild, seedRegistryCredential } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { FakeAppRuntime } from "@test/services/fake-app-runtime";

const REGISTRY_HOST = "registry.pull-credential-rotation.test";
const SHARED_CREDENTIALS = { host: REGISTRY_HOST, username: "console-builder", password: "shared-secret" };

describe(PullCredentialRotationService.name, () => {
  it("writes a pull credential of the App's own into its running deployment and revokes the ones it held before", async () => {
    const { service, seedRunningApp, findCredentialsOf, findApp, runtime, logger } = await setup();
    const app = await seedRunningApp();
    const older = await seedRegistryCredential({ appId: app.id, createdAt: new Date("2026-12-01T00:00:00.000Z") });

    await service.rotateAll({ dryRun: false });

    const written = runtime.pullCredentialsOf(app.id);
    const credentials = await findCredentialsOf(app.id);
    const issued = credentials.find(({ id }) => written?.username === `pull_${id}`);
    expect(written).toEqual({ host: REGISTRY_HOST, username: `pull_${issued?.id}`, password: expect.any(String) });
    expect(matchesRegistrySecret(written?.password ?? "", issued?.secretHash ?? null)).toBe(true);
    expect(issued?.revokedAt).toBeNull();
    expect(credentials.find(({ id }) => id === older.id)?.revokedAt).toEqual(expect.any(Date));
    expect(logger.info).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATED", appId: app.id, outcome: "rotated" });
    expect(await findApp(app.id)).toMatchObject({ registryCredentialId: issued?.id });
  });

  it("leaves an App with a release in progress to that release, issuing nothing", async () => {
    const { service, seedRunningApp, findCredentialsOf, runtime, logger } = await setup();
    const app = await seedRunningApp();
    await seedAppBuild({ appId: app.id, status: "deploying" });

    await service.rotateAll({ dryRun: false });

    expect(runtime.pullCredentialsOf(app.id)).toEqual(SHARED_CREDENTIALS);
    expect(await findCredentialsOf(app.id)).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATED", appId: app.id, outcome: "release_in_progress" });
  });

  it("leaves an App to an overlapping run that revoked the credential this run issued, so its deployment keeps the one still valid", async () => {
    const { service, seedRunningApp, findCredentialsOf, runtime, imageRegistryService, logger } = await setup();
    const app = await seedRunningApp();
    const issuePullCredentials = imageRegistryService.issuePullCredentials.bind(imageRegistryService);
    let overlapping: Awaited<ReturnType<typeof issuePullCredentials>> | undefined;
    vi.spyOn(imageRegistryService, "issuePullCredentials").mockImplementationOnce(async appId => {
      const issued = await issuePullCredentials(appId);
      overlapping = await issuePullCredentials(appId);
      await runtime.updatePullCredentials(app, overlapping.credentials!);
      await imageRegistryService.revokePullCredentialsOtherThan(appId, overlapping.credentialId!);

      return issued;
    });

    const summary = await service.rotateAll({ dryRun: false });

    expect(summary.superseded).toBe(1);
    expect(runtime.pullCredentialsOf(app.id)).toEqual(overlapping?.credentials);
    expect((await findCredentialsOf(app.id)).find(({ id }) => id === overlapping?.credentialId)?.revokedAt).toBeNull();
    expect(logger.info).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATED", appId: app.id, outcome: "superseded" });
  });

  it("revokes nothing for an App whose deployment is not running, so the credential it still holds keeps working", async () => {
    const { service, seedApp, findCredentialsOf, logger } = await setup();
    const app = await seedApp({ productionDeploymentRef: faker.string.numeric(7) });
    const held = await seedRegistryCredential({ appId: app.id, createdAt: new Date("2026-12-01T00:00:00.000Z") });

    await service.rotateAll({ dryRun: false });

    expect((await findCredentialsOf(app.id)).find(({ id }) => id === held.id)?.revokedAt).toBeNull();
    expect(logger.info).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATED", appId: app.id, outcome: "not_running" });
  });

  it("skips an App that has never been deployed", async () => {
    const { service, seedApp, findCredentialsOf, logger } = await setup();
    const app = await seedApp({ productionDeploymentRef: null });

    await service.rotateAll({ dryRun: false });

    expect(await findCredentialsOf(app.id)).toEqual([]);
    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ appId: app.id }));
  });

  it("goes on with the other Apps when one cannot be rotated, and counts it as failed", async () => {
    const { service, seedRunningApp, runtime, logger } = await setup();
    const failing = await seedRunningApp();
    const healthy = await seedRunningApp();
    const error = new Error("The provider did not accept the manifest");
    const updatePullCredentials = runtime.updatePullCredentials.bind(runtime);
    vi.spyOn(runtime, "updatePullCredentials").mockImplementation(async (app, credentials) => {
      if (app.id === failing.id) throw error;

      return await updatePullCredentials(app, credentials);
    });

    const summary = await service.rotateAll({ dryRun: false });

    expect(summary.failed).toBe(1);
    expect(logger.error).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATION_FAILED", appId: failing.id, error });
    expect(logger.info).toHaveBeenCalledWith({ event: "PULL_CREDENTIAL_ROTATED", appId: healthy.id, outcome: "rotated" });
  });

  it("counts the running Apps without changing anything on a dry run", async () => {
    const { service, seedRunningApp, findCredentialsOf, runtime, logger } = await setup();
    const app = await seedRunningApp();

    const summary = await service.rotateAll({ dryRun: true });

    expect(summary.would_rotate).toBeGreaterThanOrEqual(1);
    expect(summary.rotated).toBe(0);
    expect(runtime.pullCredentialsOf(app.id)).toEqual(SHARED_CREDENTIALS);
    expect(await findCredentialsOf(app.id)).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "PULL_CREDENTIAL_ROTATION_FINISHED", dryRun: true }));
  });

  it("counts an App with a release in progress as left to that release on a dry run, as a real run would", async () => {
    const { service, seedRunningApp, findCredentialsOf } = await setup();
    const app = await seedRunningApp();
    const before = await service.rotateAll({ dryRun: true });
    await seedAppBuild({ appId: app.id, status: "deploying" });

    const after = await service.rotateAll({ dryRun: true });

    expect(after.release_in_progress).toBe(before.release_in_progress + 1);
    expect(after.would_rotate).toBe(before.would_rotate - 1);
    expect(await findCredentialsOf(app.id)).toEqual([]);
  });

  it("refuses to run before the registry uses token auth", async () => {
    const { service } = await setup({ tokenAuth: false });

    await expect(service.rotateAll({ dryRun: false })).rejects.toThrow("The image registry does not use token auth yet");
  });

  async function setup(input: { tokenAuth?: boolean } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const credentialsTable = resolveTable("RegistryCredentials");
    const appsTable = resolveTable("Apps");
    const { user, organization } = await seedOrganizationWithOwner();
    const runtime = new FakeAppRuntime();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const registryTokenService = mock<RegistryTokenService>({ isConfigured: input.tokenAuth ?? true });
    const config = envSchema.parse({
      GIT_DEPLOYMENTS_REGISTRY_HOST: REGISTRY_HOST,
      GIT_DEPLOYMENTS_REGISTRY_USERNAME: SHARED_CREDENTIALS.username,
      GIT_DEPLOYMENTS_REGISTRY_PASSWORD: SHARED_CREDENTIALS.password
    });
    const imageRegistryService = new ImageRegistryService(config, registryTokenService, container.resolve(RegistryCredentialRepository), createLogger);
    const service = new PullCredentialRotationService(
      container.resolve(AppRepository),
      container.resolve(AppBuildRepository),
      imageRegistryService,
      registryTokenService,
      container.resolve(TxService),
      runtime,
      createLogger
    );

    async function seedOwnApp(overrides: { productionDeploymentRef: string | null }) {
      return await seedApp({ organizationId: organization.id, userId: user.id, ...overrides });
    }

    async function seedRunningApp() {
      const app = await seedOwnApp({ productionDeploymentRef: faker.string.numeric(7) });
      await runtime.deploy(app, { image: `${REGISTRY_HOST}/apps/${app.id}@sha256:${"a".repeat(64)}`, credentials: SHARED_CREDENTIALS });

      return app;
    }

    async function findCredentialsOf(appId: string) {
      return await db.select().from(credentialsTable).where(eq(credentialsTable.appId, appId));
    }

    async function findApp(id: string) {
      const [row] = await db.select().from(appsTable).where(eq(appsTable.id, id));

      return row;
    }

    return { service, runtime, logger, imageRegistryService, seedApp: seedOwnApp, seedRunningApp, findCredentialsOf, findApp };
  }
});
