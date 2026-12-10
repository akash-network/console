import assert from "http-assert";
import { inject, singleton } from "tsyringe";

import { StripeService } from "@src/billing/services/stripe/stripe.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { type UserOutput, UserRepository } from "@src/user/repositories";
import { BlockedEmailDomainService } from "@src/workload-abuse/services/blocked-email-domain/blocked-email-domain.service";
import { TrialSignupHoldService } from "@src/workload-abuse/services/trial-signup-hold/trial-signup-hold.service";

/** Names the domain, unlike the registration refusal: only a verified account holder sees it, and support needs to be able to act on it. */
export const TRIAL_BLOCKED_DOMAIN_MESSAGE = "Trial is not available for this email domain. Please contact support for assistance.";

export const TRIAL_UNAVAILABLE_MESSAGE = "Unable to start trial. Please contact support for assistance.";

export const TRIAL_EMAIL_VERIFICATION_REQUIRED_MESSAGE = "Confirm your email address to start your trial.";

export const EMAIL_VERIFICATION_REQUIRED_ERROR_CODE = "email_verification_required";

/** The refusals that keep a wallet from ever being activated, shared by the activation itself and by the spends that would otherwise wait on it. */
@singleton()
export class TrialEligibilityService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly featureFlagsService: FeatureFlagsService,
    private readonly stripeService: StripeService,
    private readonly userRepository: UserRepository,
    private readonly blockedEmailDomainService: BlockedEmailDomainService,
    private readonly trialSignupHoldService: TrialSignupHoldService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: TrialEligibilityService.name });
  }

  async assertNoDuplicateFingerprint(user: UserOutput): Promise<void> {
    await this.#assertNotRefused(user, await this.#hasDuplicateFingerprint(user), TRIAL_UNAVAILABLE_MESSAGE);
  }

  async #hasDuplicateFingerprint(user: UserOutput): Promise<boolean> {
    if (!this.stripeService.isProduction) return false;
    if (!this.featureFlagsService.isEnabledForSubject(FeatureFlags.TRIAL_FINGERPRINT_CHECK, user.id)) return false;
    if (!user.lastFingerprint) return false;

    const usersWithSameFingerprint = await this.userRepository.findTrialUsersByFingerprint(user.lastFingerprint, user.id);

    return usersWithSameFingerprint.length > 0;
  }

  async assertEmailDomainNotBlocked(user: UserOutput): Promise<void> {
    await this.#assertNotRefused(user, await this.blockedEmailDomainService.isBlockedEmail(user.email), TRIAL_BLOCKED_DOMAIN_MESSAGE);
  }

  async assertNotHeld(user: UserOutput): Promise<void> {
    await this.#assertNotRefused(user, await this.trialSignupHoldService.isHeld(user), TRIAL_UNAVAILABLE_MESSAGE);
  }

  async #assertNotRefused(user: UserOutput, isRefused: boolean, message: string): Promise<void> {
    if (isRefused) await this.#rememberRefusal(user);
    assert(!isRefused, 400, message);
  }

  /** Written outside the transaction around it, which the refusal rolls back, and never in the way of the refusal itself. */
  async #rememberRefusal(user: UserOutput): Promise<void> {
    if (user.trialUnavailableAt) return;

    try {
      await this.txService.outsideTransaction(async () => await this.userRepository.markTrialUnavailable(user.id));
    } catch (error) {
      this.logger.error({ event: "TRIAL_UNAVAILABLE_MARK_FAILED", userId: user.id, error });
    }
  }

  /** Runs outside the transaction around it and never fails its caller, since an activation rolled back over it would leave its chain grant behind. */
  async forgetRefusal(userId: UserOutput["id"]): Promise<void> {
    try {
      await this.txService.outsideTransaction(async () => await this.userRepository.clearTrialUnavailable(userId));
    } catch (error) {
      this.logger.error({ event: "TRIAL_UNAVAILABLE_CLEAR_FAILED", userId, error });
    }
  }

  /** Re-evaluated on every call rather than answered from the remembered refusal, because a hold lifts by itself once the linked accounts leave its window. */
  async assertEligible(userId: UserOutput["id"]): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user) return;

    this.#assertEmailVerified(user);
    await this.assertNoDuplicateFingerprint(user);
    await this.assertEmailDomainNotBlocked(user);
    await this.assertNotHeld(user);
  }

  /** An unconfirmed email is asked for rather than counted as a refusal, since confirming it is all that stands between the account and its trial. */
  async isRefused(userId: UserOutput["id"]): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user) return false;

    this.#assertEmailVerified(user);

    const isRefused =
      (await this.#hasDuplicateFingerprint(user)) ||
      (await this.blockedEmailDomainService.isBlockedEmail(user.email)) ||
      (await this.trialSignupHoldService.isHeld(user));
    if (isRefused) await this.#rememberRefusal(user);

    return isRefused;
  }

  #assertEmailVerified(user: UserOutput): void {
    assert(user.emailVerified, 403, TRIAL_EMAIL_VERIFICATION_REQUIRED_MESSAGE, { errorCode: EMAIL_VERIFICATION_REQUIRED_ERROR_CODE });
  }
}
