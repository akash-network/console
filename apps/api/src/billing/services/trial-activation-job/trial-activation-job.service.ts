import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ActivateTrial } from "@src/billing/events/activate-trial";
import { FollowUpTrialActivation } from "@src/billing/events/follow-up-trial-activation";
import { TrialEligibilityService } from "@src/billing/services/trial-eligibility/trial-eligibility.service";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY } from "@src/core";
import type { UserOutput } from "@src/user/repositories";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";

export const TRIAL_REFUSED_SPEND_MESSAGE =
  "A free trial isn't available for this account, so deploying needs credits. Contact support if you think this is a mistake.";

export const TRIAL_REFUSED_ERROR_CODE = "trial_unavailable";

/** The alert on `TRIAL_ACTIVATION_SLOW` reads as "activation takes longer than this". */
export const TRIAL_ACTIVATION_FOLLOW_UP_SECONDS = 60;

function activateTrialKeyFor(userId: UserOutput["id"]): string {
  return `${ActivateTrial.name}.${userId}`;
}

@singleton()
export class TrialActivationJobService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly accountStatusGuard: AccountStatusGuard,
    private readonly trialEligibilityService: TrialEligibilityService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: TrialActivationJobService.name });
  }

  /**
   * Enqueues background provisioning of a user's trial wallet (on-chain grants + activation). Deduplicated per
   * user via a singleton key, so registration, email verification, and the spend-side self-heal can all request
   * it without stacking jobs. Idempotent downstream: {@link WalletInitializerService.initializeAndGrantTrialLimits}
   * no-ops once the wallet is already activated.
   */
  async schedule(userId: UserOutput["id"]): Promise<void> {
    await this.jobQueueService.enqueue(new ActivateTrial({ userId }), { singletonKey: activateTrialKeyFor(userId) });
    await this.scheduleFollowUp({ userId, requestedAt: new Date().toISOString(), attempt: 1 });
  }

  /** No retries of its own, because the follow-up that asks for it comes back a minute later anyway. */
  async retryOnce(userId: UserOutput["id"]): Promise<void> {
    await this.jobQueueService.enqueue(new ActivateTrial({ userId }), { singletonKey: activateTrialKeyFor(userId), retryLimit: 0 });
  }

  /** Never fails its caller, since the activation it follows is already queued. */
  async scheduleFollowUp(followUp: FollowUpTrialActivation["data"]): Promise<void> {
    try {
      await this.jobQueueService.enqueue(new FollowUpTrialActivation(followUp), {
        singletonKey: `${FollowUpTrialActivation.name}.${followUp.userId}`,
        startAfter: TRIAL_ACTIVATION_FOLLOW_UP_SECONDS
      });
    } catch (error) {
      this.logger.error({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION_FOLLOW_UP", userId: followUp.userId, error });
    }
  }

  /**
   * Guards a coupon redemption, which needs the trial's on-chain grants in place. When the wallet isn't activated yet it (best-effort) re-requests activation and throws a retriable
   * `wallet_provisioning` 409, so the client waits for provisioning to land instead of hitting a bare chain/funding
   * error. A failed re-enqueue is logged but still yields the 409 — the next client retry re-requests it.
   * A suspended or terminated account is refused with its own 403 instead, and a user whose trial is refused gets
   * that refusal, since neither wallet is ever activated and a 409 would have the client retry forever.
   */
  async assertActivated(wallet: { userId: UserOutput["id"]; activatedAt?: Date | null }): Promise<void> {
    if (wallet.activatedAt) return;

    await this.accountStatusGuard.assertUserMaySpend(wallet.userId);
    await this.trialEligibilityService.assertEligible(wallet.userId);
    await this.#requestActivation(wallet.userId);
  }

  /** Guards a deployment spend: an account refused its trial can still pay for credits, so it is asked for them with a 402 rather than refused. */
  async assertActivatedForSpend(wallet: { userId: UserOutput["id"]; activatedAt?: Date | null }): Promise<void> {
    if (wallet.activatedAt) return;

    await this.accountStatusGuard.assertUserMaySpend(wallet.userId);
    if (await this.trialEligibilityService.isRefused(wallet.userId)) {
      throw createError(402, TRIAL_REFUSED_SPEND_MESSAGE, { errorCode: TRIAL_REFUSED_ERROR_CODE });
    }

    await this.#requestActivation(wallet.userId);
  }

  /** Guards a paid top-up only: it waits for a trial still on its way, so paying does not forfeit it, and lets through an account refused its trial, whose wallet the payment activates. A coupon is free credit, so it stays behind assertActivated. */
  async assertActivatedOrTrialRefused(wallet: { userId: UserOutput["id"]; activatedAt?: Date | null }): Promise<void> {
    if (wallet.activatedAt) return;

    await this.accountStatusGuard.assertUserMaySpend(wallet.userId);
    if (await this.trialEligibilityService.isRefused(wallet.userId)) return;

    await this.#requestActivation(wallet.userId);
  }

  async #requestActivation(userId: UserOutput["id"]): Promise<never> {
    try {
      await this.schedule(userId);
    } catch (error) {
      this.logger.error({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION", userId, error });
    }
    throw createError(409, "Wallet is still being provisioned, please retry shortly", { errorCode: "wallet_provisioning" });
  }
}
