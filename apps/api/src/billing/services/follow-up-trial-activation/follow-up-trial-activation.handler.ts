import { inject, singleton } from "tsyringe";

import { FollowUpTrialActivation } from "@src/billing/events/follow-up-trial-activation";
import { UserWalletRepository } from "@src/billing/repositories";
import { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import { type CreateLogger, JobHandler, JobPayload, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { type UserOutput, UserRepository } from "@src/user/repositories";

export const MAX_TRIAL_ACTIVATION_FOLLOW_UPS = 30;

@singleton()
export class FollowUpTrialActivationHandler implements JobHandler<FollowUpTrialActivation> {
  public readonly accepts = FollowUpTrialActivation;

  public readonly concurrency = 2;

  public readonly policy = "short";

  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userRepository: UserRepository,
    private readonly trialActivationJobService: TrialActivationJobService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: FollowUpTrialActivationHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ userId, requestedAt, attempt }: JobPayload<FollowUpTrialActivation>): Promise<void> {
    if (!(await this.#isStillAwaitingTrial(userId))) return;

    this.logger.warn({ event: "TRIAL_ACTIVATION_SLOW", userId, waitingMs: Date.now() - Date.parse(requestedAt), followUp: attempt });
    await this.trialActivationJobService.retryOnce(userId);

    if (attempt < MAX_TRIAL_ACTIVATION_FOLLOW_UPS) {
      await this.trialActivationJobService.scheduleFollowUp({ userId, requestedAt, attempt: attempt + 1 });
    }
  }

  /** A held, refused or restricted account is never activated, so waiting on it would report a stall that is not one. */
  async #isStillAwaitingTrial(userId: UserOutput["id"]): Promise<boolean> {
    const wallet = await this.userWalletRepository.unscoped("wallet-provisioning").findOneByUserId(userId);
    if (wallet?.activatedAt) return false;

    const user = await this.userRepository.findById(userId);

    return !!user && !user.trialUnavailableAt && user.accountStatus === "active";
  }
}
