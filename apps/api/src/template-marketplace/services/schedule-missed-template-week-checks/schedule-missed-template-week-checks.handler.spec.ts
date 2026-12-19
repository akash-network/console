import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { CreateLogger, JobQueueService, TxService } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type {
  LeaseDueWeekCheck,
  TemplateUsageEventRepository
} from "@src/template-marketplace/repositories/template-usage-event/template-usage-event.repository";
import type { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { ScheduleMissedTemplateWeekChecksHandler } from "./schedule-missed-template-week-checks.handler";
import { ScheduleMissedTemplateWeekChecks } from "./schedule-missed-template-week-checks.job";

import { mockConfigService } from "@test/mocks/config-service.mock";

describe(ScheduleMissedTemplateWeekChecksHandler.name, () => {
  describe("seed", () => {
    it("queues one backfill under a fixed key, however many replicas seed it", async () => {
      const { handler, jobQueueService } = setup();

      await handler.seed();

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new ScheduleMissedTemplateWeekChecks(), { singletonKey: "scheduleMissedTemplateWeekChecks" });
    });

    it("logs a failed seed instead of throwing", async () => {
      const { handler, jobQueueService, logger } = setup();
      const error = new Error("queue down");
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(handler.seed()).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith({ event: "TEMPLATE_WEEK_CHECKS_BACKFILL_SCHEDULE_FAILED", error });
    });
  });

  describe("handle", () => {
    it("schedules the 7-day check of every lease of the network that missed one", async () => {
      const leases = [buildLease(), buildLease()];
      const { handler, templateUsageEventRepository, templateUsageService, logger } = setup({ leases, network: "sandbox" });

      await handler.handle();

      expect(templateUsageEventRepository.hasAnyWeekCheck).toHaveBeenCalledWith("sandbox");
      expect(templateUsageEventRepository.findLeasesDueWeekCheck).toHaveBeenCalledWith("sandbox");
      expect(templateUsageService.scheduleWeekCheck.mock.calls).toEqual([[leases[0]], [leases[1]]]);
      expect(logger.info).toHaveBeenCalledWith({ event: "TEMPLATE_WEEK_CHECKS_BACKFILLED", network: "sandbox", leases: 2 });
    });

    it("does nothing once a 7-day event was recorded on the network", async () => {
      const { handler, templateUsageEventRepository, templateUsageService } = setup({ leases: [buildLease()], hasWeekCheck: true });

      await handler.handle();

      expect(templateUsageEventRepository.findLeasesDueWeekCheck).not.toHaveBeenCalled();
      expect(templateUsageService.scheduleWeekCheck).not.toHaveBeenCalled();
    });

    it("checks and queues inside one transaction, so a failed schedule leaves none of the run's checks queued", async () => {
      const { handler, txService, templateUsageEventRepository, templateUsageService } = setup({ leases: [buildLease(), buildLease()] });
      let insideTransaction = false;
      txService.transaction.mockImplementation(async cb => {
        insideTransaction = true;
        try {
          return await cb();
        } finally {
          insideTransaction = false;
        }
      });
      const callsInsideTransaction: boolean[] = [];
      templateUsageEventRepository.hasAnyWeekCheck.mockImplementation(async () => {
        callsInsideTransaction.push(insideTransaction);
        return false;
      });
      templateUsageService.scheduleWeekCheck.mockImplementation(async () => {
        callsInsideTransaction.push(insideTransaction);
      });

      await handler.handle();

      expect(callsInsideTransaction).toEqual([true, true, true]);
      expect(txService.transaction).toHaveBeenCalledTimes(1);
    });

    it("logs nothing when a 7-day event already ended the backfill", async () => {
      const { handler, logger } = setup({ hasWeekCheck: true });

      await handler.handle();

      expect(logger.info).not.toHaveBeenCalled();
    });

    it("throws a failed schedule so the job retries", async () => {
      const { handler, templateUsageService } = setup({ leases: [buildLease()] });
      const error = new Error("queue down");
      templateUsageService.scheduleWeekCheck.mockRejectedValue(error);

      await expect(handler.handle()).rejects.toBe(error);
    });
  });

  it("declares no permissions and the exclusive policy", () => {
    const { handler } = setup();

    expect({ permissions: handler.requiresPermission(), policy: handler.policy }).toEqual({ permissions: [], policy: "exclusive" });
  });

  function buildLease(): LeaseDueWeekCheck {
    return {
      deploymentSettingId: faker.string.uuid(),
      walletId: faker.number.int({ min: 1, max: 10_000 }),
      dseq: faker.string.numeric(10),
      isTrial: faker.datatype.boolean(),
      leaseCreatedAt: faker.date.recent({ days: 7 })
    };
  }

  function setup(input: { leases?: LeaseDueWeekCheck[]; hasWeekCheck?: boolean; network?: string } = {}) {
    const jobQueueService = mock<JobQueueService>();
    const templateUsageEventRepository = mock<TemplateUsageEventRepository>();
    templateUsageEventRepository.hasAnyWeekCheck.mockResolvedValue(input.hasWeekCheck ?? false);
    templateUsageEventRepository.findLeasesDueWeekCheck.mockResolvedValue(input.leases ?? []);
    const templateUsageService = mock<TemplateUsageService>();
    const coreConfig = mockConfigService<CoreConfigService>({ NETWORK: input.network ?? "mainnet" });
    const txService = mock<TxService>({ transaction: vi.fn(async cb => await cb()) as TxService["transaction"] });
    const logger = mock<ReturnType<CreateLogger>>();
    const handler = new ScheduleMissedTemplateWeekChecksHandler(
      jobQueueService,
      templateUsageEventRepository,
      templateUsageService,
      coreConfig,
      txService,
      vi.fn<CreateLogger>(() => logger)
    );

    return { handler, jobQueueService, templateUsageEventRepository, templateUsageService, txService, logger };
  }
});
