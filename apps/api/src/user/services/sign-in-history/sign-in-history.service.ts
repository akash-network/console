import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { ClientLocation } from "@src/middlewares/clientInfoMiddleware";
import { UserSignInRepository } from "@src/user/repositories/user-sign-in/user-sign-in.repository";
import { PurgeExpiredSignIns, purgeExpiredSignInsOptionsFor } from "@src/user/services/purge-expired-sign-ins/purge-expired-sign-ins.job";

export type SignIn = { userId: string; ip: string | undefined; location: ClientLocation | undefined };

@singleton()
export class SignInHistoryService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userSignInRepository: UserSignInRepository,
    private readonly jobQueueService: JobQueueService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: SignInHistoryService.name });
  }

  /** The user is already signed in with the auth provider by now, so a failed write is logged rather than failing the sign-in. */
  async record({ userId, ip, location }: SignIn): Promise<void> {
    try {
      await this.userSignInRepository.create({ userId, ip, countryCode: location?.countryCode, regionCode: location?.regionCode });
    } catch (error) {
      this.#logger.error({ event: "SIGN_IN_RECORD_FAILED", userId, error });
    }

    try {
      await this.jobQueueService.enqueue(new PurgeExpiredSignIns(), purgeExpiredSignInsOptionsFor(new Date()));
    } catch (error) {
      this.#logger.error({ event: "SIGN_IN_PURGE_QUEUE_FAILED", error });
    }
  }
}
