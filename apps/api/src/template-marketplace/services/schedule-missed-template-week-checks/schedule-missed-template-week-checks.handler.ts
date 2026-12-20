import { inject, singleton } from "tsyringe";

import { type CreateLogger, type JobHandler, type JobPermissions, LOGGER_FACTORY, TxService } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { TemplateUsageEventRepository } from "@src/template-marketplace/repositories/template-usage-event/template-usage-event.repository";
import { TemplateUsageService } from "@src/template-marketplace/services/template-usage/template-usage.service";
import { SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY, ScheduleMissedTemplateWeekChecks } from "./schedule-missed-template-week-checks.job";

/** Gives the leases that passed their 24-hour check in the week before 7-day checks shipped the 7-day check they missed. */
@singleton()
export class ScheduleMissedTemplateWeekChecksHandler implements JobHandler<ScheduleMissedTemplateWeekChecks> {
  public readonly accepts = ScheduleMissedTemplateWeekChecks;

  public readonly policy = "exclusive";

  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly templateUsageEventRepository: TemplateUsageEventRepository,
    private readonly templateUsageService: TemplateUsageService,
    private readonly coreConfig: CoreConfigService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ScheduleMissedTemplateWeekChecksHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  /** Every replica seeds on boot, so a failure here waits for the next boot rather than keeping the workers down. */
  async seed(): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new ScheduleMissedTemplateWeekChecks(), { singletonKey: SCHEDULE_MISSED_TEMPLATE_WEEK_CHECKS_KEY });
    } catch (error) {
      this.logger.error({ event: "TEMPLATE_WEEK_CHECKS_BACKFILL_SCHEDULE_FAILED", error });
    }
  }

  /** Stops for good once any 7-day event is recorded on the network, so its checks are queued all or none: a partly queued run would let one of them end the retries. */
  async handle(): Promise<void> {
    const network = this.coreConfig.get("NETWORK");

    const leases = await this.txService.transaction(async () => {
      if (await this.templateUsageEventRepository.hasAnyWeekCheck(network)) return undefined;

      const leasesDueWeekCheck = await this.templateUsageEventRepository.findLeasesDueWeekCheck(network);

      for (const lease of leasesDueWeekCheck) {
        await this.templateUsageService.scheduleWeekCheck(lease);
      }

      return leasesDueWeekCheck;
    });

    if (leases) this.logger.info({ event: "TEMPLATE_WEEK_CHECKS_BACKFILLED", network, leases: leases.length });
  }
}
