import { subHours } from "date-fns";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, type JobHandler, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { UserSignInRepository } from "@src/user/repositories/user-sign-in/user-sign-in.repository";
import { UserConfigService } from "@src/user/services/user-config/user-config.service";
import { PURGE_EXPIRED_SIGN_INS_BATCH_SIZE, PurgeExpiredSignIns } from "./purge-expired-sign-ins.job";

@singleton()
export class PurgeExpiredSignInsHandler implements JobHandler<PurgeExpiredSignIns> {
  public readonly accepts = PurgeExpiredSignIns;

  /** One waiting purge for every account, so each sign-in after the one that queued it queues nothing. */
  public readonly policy = "short";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userSignInRepository: UserSignInRepository,
    private readonly config: UserConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: PurgeExpiredSignInsHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle(): Promise<void> {
    const createdBefore = subHours(new Date(), this.config.get("SIGN_IN_HISTORY_RETENTION_DAYS") * 24);
    let purged = 0;

    while (true) {
      const deleted = await this.userSignInRepository.deleteOfActiveAccountsCreatedBefore(createdBefore, PURGE_EXPIRED_SIGN_INS_BATCH_SIZE);
      purged += deleted;
      if (deleted < PURGE_EXPIRED_SIGN_INS_BATCH_SIZE) break;
    }

    this.#logger.info({ event: "EXPIRED_SIGN_INS_PURGED", createdBefore: createdBefore.toISOString(), purged });
  }
}
