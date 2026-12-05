import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { CheckTemplateDeploymentStillRunningHandler } from "./check-template-deployment-still-running.handler";
import { CheckTemplateDeploymentStillRunning, checkTemplateDeploymentStillRunningKeyFor } from "./check-template-deployment-still-running.job";

import { createDeployment, createDeploymentGroup, createLease, createProvider } from "@test/seeders";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";

const CHECK_JOB_NAME = CheckTemplateDeploymentStillRunning[JOB_NAME];

const jobWorkers = useJobWorkers(() => [container.resolve(CheckTemplateDeploymentStillRunningHandler)]);

describe(CheckTemplateDeploymentStillRunningHandler.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  it("records a deployment still holding an active lease", async () => {
    const { handler, payload, setting } = await setup({ lease: "active" });

    await handler.handle(payload);

    expect(await findEventsOf(setting.id)).toEqual([
      expect.objectContaining({
        source: "awesome_akash",
        templateRef: "hello-world",
        action: "still_running_24h",
        userId: setting.userId,
        dseq: setting.dseq,
        isTrial: true
      })
    ]);
  });

  it("keeps the trial state of the lease when the trial converts before the check", async () => {
    await jobWorkers();
    const { handler, wallet, setting } = await setup({ lease: "active" });
    await container.resolve(TemplateUsageService).recordLeaseCreated({ walletId: wallet.id, dseq: setting.dseq, leaseCreatedAt: new Date() });
    const [check] = await findJobRows<CheckTemplateDeploymentStillRunning["data"] & { version: 1 }>(CheckTemplateDeploymentStillRunning[JOB_NAME], {
      singletonKey: checkTemplateDeploymentStillRunningKeyFor(setting.id)
    });
    await convertTrial(wallet.id);

    await handler.handle(check.data);

    expect((await findEventsOf(setting.id)).map(({ action, isTrial }) => ({ action, isTrial }))).toEqual(
      expect.arrayContaining([
        { action: "lease_created", isTrial: true },
        { action: "still_running_24h", isTrial: true }
      ])
    );
  });

  it("follows a deployment still running after 24 hours up a week after its lease started, and records it once when still running then, run the way a worker runs it", async () => {
    const { enqueue, startWorkers } = await jobWorkers();
    const { wallet, setting } = await setup({ lease: "active" });
    const dayCheckKey = checkTemplateDeploymentStillRunningKeyFor(setting.id);
    const weekCheckKey = checkTemplateDeploymentStillRunningKeyFor(setting.id, "7d");
    const leaseCreatedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await container.resolve(TemplateUsageService).recordLeaseCreated({ walletId: wallet.id, dseq: setting.dseq, leaseCreatedAt });
    await startWorkers();
    await expectJobCompleted(CHECK_JOB_NAME, { singletonKey: dayCheckKey });
    const [weekCheck] = await findChecks(weekCheckKey);

    await makeJobDue(CHECK_JOB_NAME, { singletonKey: weekCheckKey });
    await expectJobCompleted(CHECK_JOB_NAME, { singletonKey: weekCheckKey });
    await deleteCompletedJobs(CHECK_JOB_NAME);
    await enqueue(new CheckTemplateDeploymentStillRunning(weekCheck.data), { singletonKey: weekCheckKey });
    await expectJobCompleted(CHECK_JOB_NAME, { singletonKey: weekCheckKey });

    expect(new Date(weekCheck.start_after)).toEqual(new Date(leaseCreatedAt.getTime() + 7 * 24 * 60 * 60 * 1000));
    expect(weekCheck.data).toMatchObject({ deploymentSettingId: setting.id, walletId: wallet.id, dseq: setting.dseq, isTrial: true, checkpoint: "7d" });
    expect((await findEventsOf(setting.id)).map(({ action }) => action).sort()).toEqual(["lease_created", "still_running_24h", "still_running_7d"]);
  });

  it("records once when the job runs twice", async () => {
    const { handler, payload, setting } = await setup({ lease: "active" });

    await handler.handle(payload);
    await handler.handle(payload);

    expect(await findEventsOf(setting.id)).toHaveLength(1);
  });

  it("records nothing for a deployment whose leases closed", async () => {
    const { handler, payload, setting } = await setup({ lease: "closed" });

    await expect(handler.handle(payload)).resolves.toBeUndefined();

    expect(await findEventsOf(setting.id)).toEqual([]);
  });

  it("records nothing for a deployment the console no longer holds a record of", async () => {
    const { handler, payload } = await setup({ lease: "active" });
    const missingSettingId = faker.string.uuid();

    await expect(handler.handle({ ...payload, deploymentSettingId: missingSettingId })).resolves.toBeUndefined();

    expect(await findEventsOf(missingSettingId)).toEqual([]);
  });

  async function findChecks(singletonKey: string) {
    return await findJobRows<CheckTemplateDeploymentStillRunning["data"] & { version: 1 }>(CHECK_JOB_NAME, { singletonKey });
  }

  async function convertTrial(walletId: number) {
    const wallets = resolveTable("UserWallets");

    await container.resolve<ApiPgDatabase>(POSTGRES_DB).update(wallets).set({ isTrialing: false }).where(eq(wallets.id, walletId));
  }

  async function findEventsOf(deploymentSettingId: string) {
    const events = resolveTable("TemplateUsageEvents");

    return await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(events).where(eq(events.deploymentSettingId, deploymentSettingId));
  }

  async function setup(input: { lease: "active" | "closed" }) {
    const { user, wallet, address } = await seedUserWithWallet({ isTrialing: true });
    const setting = await seedDeploymentSetting({ userId: user.id, templateId: "hello-world" });
    const provider = await createProvider();
    const deployment = await createDeployment({ owner: address, dseq: setting.dseq });
    const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: address, dseq: setting.dseq, gseq: 1 });
    await createLease({
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      owner: address,
      dseq: setting.dseq,
      gseq: 1,
      oseq: 1,
      providerAddress: provider.owner,
      closedHeight: input.lease === "closed" ? 10_000 : undefined
    });

    return {
      handler: container.resolve(CheckTemplateDeploymentStillRunningHandler),
      payload: { deploymentSettingId: setting.id, walletId: wallet.id, dseq: setting.dseq, isTrial: true, version: 1 as const },
      wallet,
      setting
    };
  }
});
