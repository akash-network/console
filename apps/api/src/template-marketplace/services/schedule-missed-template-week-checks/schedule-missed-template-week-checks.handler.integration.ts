import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import { addDays, subDays } from "date-fns";
import { container } from "tsyringe";

import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { CheckTemplateDeploymentStillRunningHandler } from "@src/template-marketplace/services/check-template-deployment-still-running/check-template-deployment-still-running.handler";
import {
  CheckTemplateDeploymentStillRunning,
  checkTemplateDeploymentStillRunningKeyFor
} from "@src/template-marketplace/services/check-template-deployment-still-running/check-template-deployment-still-running.job";
import { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { ScheduleMissedTemplateWeekChecksHandler } from "./schedule-missed-template-week-checks.handler";
import { SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY, ScheduleMissedTemplateWeekChecks } from "./schedule-missed-template-week-checks.job";

import { seedOrganization } from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, expectJobCompleted, findJobRows, makeJobDue, useJobWorkers } from "@test/services/job-queue-harness";

const BACKFILL_JOB_NAME = ScheduleMissedTemplateWeekChecks[JOB_NAME];
const CHECK_JOB_NAME = CheckTemplateDeploymentStillRunning[JOB_NAME];

const jobWorkers = useJobWorkers(() => [
  container.resolve(ScheduleMissedTemplateWeekChecksHandler),
  container.resolve(CheckTemplateDeploymentStillRunningHandler)
]);

function db() {
  return container.resolve<ApiPgDatabase>(POSTGRES_DB);
}

describe(ScheduleMissedTemplateWeekChecksHandler.name, () => {
  it("queues the 7-day check a lease that passed its 24-hour check missed, run the way a worker runs it", async () => {
    const { enqueueBackfill, startWorkers, seedPassedDay, findWeekChecksOf } = await setup();
    const passed = await seedPassedDay({ leaseCreatedAt: subDays(new Date(), 3), isTrial: true });

    await enqueueBackfill();
    await startWorkers();

    await expectJobCompleted(BACKFILL_JOB_NAME, { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY });
    const weekChecks = await findWeekChecksOf([passed]);
    expect(weekChecks.map(({ data, start_after }) => ({ data, startAfter: new Date(start_after) }))).toEqual([
      {
        data: { deploymentSettingId: passed.deploymentSettingId, walletId: passed.walletId, dseq: passed.dseq, isTrial: true, checkpoint: "7d", version: 1 },
        startAfter: addDays(passed.leaseCreatedAt, 7)
      }
    ]);
  });

  it("queues none of a run's checks when one fails, and every one of them on the retry", async () => {
    const { enqueueBackfill, startWorkers, seedPassedDay, findWeekChecksOf } = await setup();
    const passed = [await seedPassedDay({ leaseCreatedAt: subDays(new Date(), 2) }), await seedPassedDay({ leaseCreatedAt: subDays(new Date(), 4) })];
    const templateUsageService = container.resolve(TemplateUsageService);
    const scheduleWeekCheck = templateUsageService.scheduleWeekCheck.bind(templateUsageService);
    vi.spyOn(templateUsageService, "scheduleWeekCheck").mockImplementationOnce(scheduleWeekCheck).mockRejectedValueOnce(new Error("queue down"));

    await enqueueBackfill();
    await startWorkers();
    await vi.waitFor(
      async () => expect(await findJobRows(BACKFILL_JOB_NAME, { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY, state: "retry" })).toHaveLength(1),
      {
        timeout: 20_000,
        interval: 250
      }
    );
    const weekChecksAfterFailure = await findWeekChecksOf(passed);
    await makeJobDue(BACKFILL_JOB_NAME, { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY });
    await expectJobCompleted(BACKFILL_JOB_NAME, { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY });

    expect(weekChecksAfterFailure).toEqual([]);
    expect((await findWeekChecksOf(passed)).map(({ data }) => data.deploymentSettingId).sort()).toEqual(
      passed.map(({ deploymentSettingId }) => deploymentSettingId).sort()
    );
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    await deleteCompletedJobs(BACKFILL_JOB_NAME);
    const network = container.resolve(CoreConfigService).get("NETWORK");
    const organization = await seedOrganization();
    const wallet = await seedOrganizationWallet({ organizationId: organization.id });

    async function seedPassedDay(input: { leaseCreatedAt: Date; isTrial?: boolean }) {
      const deploymentSettingId = faker.string.uuid();
      const dseq = faker.string.numeric(10);
      const shared = { source: "console" as const, templateRef: faker.string.uuid(), network, organizationId: organization.id, deploymentSettingId, dseq };
      await db()
        .insert(resolveTable("TemplateUsageEvents"))
        .values([
          { ...shared, action: "lease_created", createdAt: input.leaseCreatedAt },
          { ...shared, action: "still_running_24h", isTrial: input.isTrial ?? false, createdAt: addDays(input.leaseCreatedAt, 1) }
        ]);

      return { deploymentSettingId, dseq, walletId: wallet.id, leaseCreatedAt: input.leaseCreatedAt };
    }

    async function findWeekChecksOf(leases: { deploymentSettingId: string }[]) {
      const rows = await Promise.all(
        leases.map(({ deploymentSettingId }) =>
          findJobRows<CheckTemplateDeploymentStillRunning["data"] & { version: 1 }>(CHECK_JOB_NAME, {
            singletonKey: checkTemplateDeploymentStillRunningKeyFor(deploymentSettingId, "7d")
          })
        )
      );

      return rows.flat();
    }

    return {
      enqueueBackfill: () => enqueue(new ScheduleMissedTemplateWeekChecks(), { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY }),
      startWorkers,
      seedPassedDay,
      findWeekChecksOf
    };
  }
});
