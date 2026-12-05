import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { UserRepository } from "@src/user/repositories";
import { RecordDeploymentSetting, RecordDeploymentSettingHandler, recordDeploymentSettingKeyFor } from "./record-deployment-setting.handler";

import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedOrganizationWithOwner, seedProject } from "@test/seeders/db/organization.seeder";
import { seedPersonalOrganizationIdOf } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, useJobWorkers } from "@test/services/job-queue-harness";

const jobWorkers = useJobWorkers(() => [container.resolve(RecordDeploymentSettingHandler)]);

describe(RecordDeploymentSettingHandler.name, () => {
  it("records a setting with auto top up on for a deployment that has none", async () => {
    const { userId, dseq, jobKey, enqueueRecord, startWorkers, findSettings } = await setup();

    await enqueueRecord();
    await startWorkers();
    await expectJobCompleted(RecordDeploymentSetting[JOB_NAME], { singletonKey: jobKey });

    const settings = await findSettings();

    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ userId, dseq, autoTopUpEnabled: true, closed: false });
  });

  it("leaves the auto top up choice a user already made alone", async () => {
    const { jobKey, enqueueRecord, startWorkers, findSettings, seedExistingSetting } = await setup();
    await seedExistingSetting({ autoTopUpEnabled: false, runtimeLimitHours: 12 });

    await enqueueRecord();
    await startWorkers();
    await expectJobCompleted(RecordDeploymentSetting[JOB_NAME], { singletonKey: jobKey });

    const settings = await findSettings();

    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ autoTopUpEnabled: false, runtimeLimitHours: 12 });
  });

  it("files the deployment into the live project of its organization the payload names", async () => {
    const { jobKey, enqueueRecord, startWorkers, findSettings } = await setup();
    const { organization } = await seedOrganizationWithOwner();
    const project = await seedProject({ organizationId: organization.id });

    await enqueueRecord({ organizationId: organization.id, projectId: project.id });
    await startWorkers();
    await expectJobCompleted(RecordDeploymentSetting[JOB_NAME], { singletonKey: jobKey });

    expect(await findSettings()).toEqual([expect.objectContaining({ organizationId: organization.id, projectId: project.id })]);
  });

  it("files the deployment into its organization's default project when the named project was deleted", async () => {
    const { jobKey, enqueueRecord, startWorkers, findSettings } = await setup();
    const { organization, project: defaultProject } = await seedOrganizationWithOwner();
    const deleted = await seedProject({ organizationId: organization.id, deletedAt: new Date() });

    await enqueueRecord({ organizationId: organization.id, projectId: deleted.id });
    await startWorkers();
    await expectJobCompleted(RecordDeploymentSetting[JOB_NAME], { singletonKey: jobKey });

    expect(await findSettings()).toEqual([expect.objectContaining({ organizationId: organization.id, projectId: defaultProject.id })]);
  });

  it("files the deployment into its organization's default project when the named project belongs to another organization", async () => {
    const { jobKey, enqueueRecord, startWorkers, findSettings } = await setup();
    const { organization, project: defaultProject } = await seedOrganizationWithOwner();
    const { project: foreign } = await seedOrganizationWithOwner();

    await enqueueRecord({ organizationId: organization.id, projectId: foreign.id });
    await startWorkers();
    await expectJobCompleted(RecordDeploymentSetting[JOB_NAME], { singletonKey: jobKey });

    expect(await findSettings()).toEqual([expect.objectContaining({ organizationId: organization.id, projectId: defaultProject.id })]);
  });

  it("refuses a second record for the same deployment while the first is still queued", async () => {
    const { enqueueRecord } = await setup();

    const first = await enqueueRecord();
    const second = await enqueueRecord();

    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
  });

  async function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const deploymentSettingsTable = resolveTable("DeploymentSettings");
    const { enqueue, startWorkers } = await jobWorkers();

    const user = await container.resolve(UserRepository).create({});
    const personalOrganizationId = await seedPersonalOrganizationIdOf(user.id);
    const dseq = createDseq();

    return {
      userId: user.id,
      dseq,
      jobKey: recordDeploymentSettingKeyFor({ userId: user.id, dseq }),
      seedExistingSetting: (overrides: { autoTopUpEnabled?: boolean; runtimeLimitHours?: number }) =>
        seedDeploymentSetting({ userId: user.id, dseq, ...overrides }),
      enqueueRecord: (filing: { organizationId?: string; projectId?: string } = {}) =>
        enqueue(new RecordDeploymentSetting({ userId: user.id, dseq, organizationId: personalOrganizationId, ...filing }), {
          singletonKey: recordDeploymentSettingKeyFor({ userId: user.id, dseq })
        }),
      startWorkers,
      findSettings: () => db.select().from(deploymentSettingsTable).where(eq(deploymentSettingsTable.userId, user.id))
    };
  }
});
