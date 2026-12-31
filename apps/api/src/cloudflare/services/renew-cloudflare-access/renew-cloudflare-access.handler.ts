import { addDays } from "date-fns";
import { inject, singleton } from "tsyringe";

import { CloudflareConnectionRepository } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { type JobHandler, type JobPermissions, JobQueueService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { RENEW_CLOUDFLARE_ACCESS_KEY, RenewCloudflareAccess } from "./renew-cloudflare-access.job";

@singleton()
export class RenewCloudflareAccessHandler implements JobHandler<RenewCloudflareAccess> {
  public readonly accepts = RenewCloudflareAccess;

  /** One queued and one running, so the run's own rescheduling and every replica's boot seed keep a single chain going. */
  public readonly policy = "stately";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareAccess: CloudflareAccessService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: RenewCloudflareAccessHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async seedNextRun(): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new RenewCloudflareAccess(), { singletonKey: RENEW_CLOUDFLARE_ACCESS_KEY });
    } catch (error) {
      this.#logger.error({ event: "CLOUDFLARE_RENEWAL_SCHEDULE_FAILED", error });
    }
  }

  async handle(): Promise<void> {
    await this.jobQueueService.enqueue(new RenewCloudflareAccess(), {
      singletonKey: RENEW_CLOUDFLARE_ACCESS_KEY,
      startAfter: addDays(new Date(), 1).toISOString()
    });

    for (const connection of await this.connectionRepository.findLapsed()) {
      try {
        await this.cloudflareAccess.openToken(connection);
      } catch (error) {
        this.#logger.warn({ event: "CLOUDFLARE_RENEWAL_FAILED", organizationId: connection.organizationId, error });
      }
    }
  }
}
