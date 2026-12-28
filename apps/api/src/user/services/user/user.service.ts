import assert from "http-assert";
import createError from "http-errors";
import randomInt from "lodash/random";
import { inject, singleton } from "tsyringe";

import { ReferralService } from "@src/affiliate/services/referral/referral.service";
import { ACCOUNT_UNAVAILABLE_ERROR_CODE, ACCOUNT_UNAVAILABLE_MESSAGE } from "@src/auth/lib/account-unavailable/account-unavailable";
import { EmailVerificationCodeService } from "@src/auth/services/email-verification-code/email-verification-code.service";
import { VerifiedEmailService } from "@src/auth/services/verified-email/verified-email.service";
import { CustomerEmailSyncService } from "@src/billing/services/customer-email-sync/customer-email-sync.service";
import { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { getPostgresError, isUniqueViolation } from "@src/core/repositories/base.repository";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { HardwareRequestClaimService } from "@src/hardware-request/services/hardware-request-claim/hardware-request-claim.service";
import type { ClientLocation } from "@src/middlewares/clientInfoMiddleware";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import type { OrganizationOutput } from "@src/organization/repositories/organization/organization.repository";
import { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import { DataKeyService } from "@src/secret/services/data-key/data-key.service";
import { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { SanctionedRegionScreeningService } from "@src/user/services/sanctioned-region-screening/sanctioned-region-screening.service";
import { SignInHistoryService } from "@src/user/services/sign-in-history/sign-in-history.service";
import { toIanaTimeZone } from "@src/utils/date/date";
import type { Browser } from "@src/workload-abuse/lib/account-hashes/account-hashes";
import { BlockedEmailDomainService } from "@src/workload-abuse/services/blocked-email-domain/blocked-email-domain.service";
import { RefusedSignupService } from "@src/workload-abuse/services/refused-signup/refused-signup.service";
import { UserInput, type UserOutput, UserRepository } from "../../repositories/user/user.repository";

@singleton()
export class UserService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly userRepository: UserRepository,
    private readonly analyticsService: AnalyticsService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger,
    private readonly notificationService: NotificationService,
    private readonly emailVerificationCodeService: EmailVerificationCodeService,
    private readonly walletInitializer: WalletInitializerService,
    private readonly trialActivationJobService: TrialActivationJobService,
    private readonly dataKeyService: DataKeyService,
    private readonly blockedEmailDomainService: BlockedEmailDomainService,
    private readonly personalOrganizationService: PersonalOrganizationService,
    private readonly txService: TxService,
    private readonly verifiedEmailService: VerifiedEmailService,
    private readonly hardwareRequestClaimService: HardwareRequestClaimService,
    private readonly accountStatusService: AccountStatusService,
    private readonly referralService: ReferralService,
    private readonly refusedSignupService: RefusedSignupService,
    private readonly customerEmailSyncService: CustomerEmailSyncService,
    private readonly sanctionedRegionScreeningService: SanctionedRegionScreeningService,
    private readonly signInHistoryService: SignInHistoryService
  ) {
    this.logger = createLogger({ context: UserService.name });
  }

  async registerUser(data: RegisterUserInput): Promise<{
    id: string;
    userId: string;
    username: string;
    email: string;
    emailVerified: boolean;
    stripeCustomerId: string | null;
    bio: string | null;
    subscribedToNewsletter: boolean;
    youtubeUsername: string | null;
    twitterUsername: string | null;
    githubUsername: string | null;
    timezone: string | null;
    isNewUser: boolean;
  }> {
    const signInEmail = await this.verifiedEmailService.getEmail(data.userId);
    assert(signInEmail, 400, "The account has no email address");

    await this.assertDomainNotBlockedForNewUser({ userId: data.userId, email: signInEmail.email, browser: { ip: data.ip, userAgent: data.userAgent } });

    const userDetails = {
      userId: data.userId,
      email: signInEmail.email,
      emailVerified: signInEmail.emailVerified,
      subscribedToNewsletter: data.subscribedToNewsletter,
      lastIp: data.ip,
      lastUserAgent: data.userAgent,
      lastFingerprint: data.fingerprint,
      lastBrowserId: data.browserId
    };

    const upserted = await this.upsertUser({
      ...userDetails,
      username: data.wantedUsername
    });
    const { wasInserted, emailChanged, organization } = upserted;
    await this.signInHistoryService.record({ userId: upserted.user.id, ip: data.ip, location: data.location });
    const user = await this.sanctionedRegionScreeningService.screen(await this.#rememberDetectedTimezone(upserted.user, data.timezone), "sign_in");

    if (emailChanged) {
      await this.customerEmailSyncService.scheduleForUser(user).catch(error => {
        this.logger.error({ event: "FAILED_TO_SCHEDULE_STRIPE_CUSTOMER_EMAIL_SYNC", id: user.id, error });
      });
    }

    this.logger.info({ event: "USER_REGISTERED", id: user.id, userId: user.userId });
    this.analyticsService.identify(user.id, {
      username: user.username,
      email: user.email
    });

    await this.walletInitializer.ensureWallet(user.id).catch(error => {
      this.logger.error({ event: "FAILED_TO_ENSURE_USER_WALLET", id: user.id, error });
    });

    await this.personalOrganizationService.adoptUserRows(user, organization).catch(error => {
      this.logger.error({ event: "FAILED_TO_ADOPT_USER_ROWS", id: user.id, organizationId: organization.id, error });
    });

    await this.ensureDataKeyBestEffort(user.id);

    if (wasInserted && data.referralCode) {
      await this.referralService.attribute({ referredUser: user, code: data.referralCode }).catch(error => {
        this.logger.error({ event: "FAILED_TO_ATTRIBUTE_REFERRAL", id: user.id, error });
      });
    }

    if (user.emailVerified) {
      await this.trialActivationJobService.schedule(user.id).catch(error => {
        this.logger.error({ event: "FAILED_TO_SCHEDULE_TRIAL_ACTIVATION", id: user.id, error });
      });
      await this.hardwareRequestClaimService.claimForVerifiedEmail(user).catch(error => {
        this.logger.error({ event: "FAILED_TO_CLAIM_HARDWARE_REQUESTS", id: user.id, error });
      });
    }

    const result = await this.notificationService.createDefaultChannel(user).catch(error => ({ error }));

    if (result?.error) {
      this.logger.error({ event: "FAILED_TO_CREATE_DEFAULT_NOTIFICATION_CHANNEL", id: user.id, error: result.error });
    }

    if (!signInEmail.emailVerified) {
      await this.emailVerificationCodeService.sendCode(user.id).catch(error => {
        this.logger.error({ event: "FAILED_TO_SEND_INITIAL_VERIFICATION_CODE", id: user.id, error });
      });
    }

    const {
      id,
      userId,
      username,
      email,
      emailVerified,
      stripeCustomerId,
      bio,
      subscribedToNewsletter,
      youtubeUsername,
      twitterUsername,
      githubUsername,
      timezone
    } = user;

    return {
      id,
      userId,
      username,
      email,
      emailVerified,
      stripeCustomerId,
      bio,
      subscribedToNewsletter,
      youtubeUsername,
      twitterUsername,
      githubUsername,
      timezone,
      isNewUser: wasInserted
    } as Awaited<ReturnType<this["registerUser"]>>;
  }

  /**
   * Refuses only an account that does not exist yet. This endpoint runs on every login, so refusing
   * unconditionally would ban an established user whose domain was blocked for somebody else's abuse —
   * and the Auth0 callback swallows this error, so they would get a session with no account behind it.
   */
  private async assertDomainNotBlockedForNewUser(data: { userId: string; email: string; browser: Browser }): Promise<void> {
    if (!(await this.blockedEmailDomainService.isBlockedEmail(data.email))) return;
    if (await this.userRepository.findByUserId(data.userId)) return;

    await this.refusedSignupService.remember(data.browser);

    this.logger.warn({ event: "REGISTRATION_BLOCKED_EMAIL_DOMAIN", userId: data.userId });

    throw createError(403, ACCOUNT_UNAVAILABLE_MESSAGE, { errorCode: ACCOUNT_UNAVAILABLE_ERROR_CODE });
  }

  /** A timezone the user picked stays theirs, while a detected one follows them to wherever they last signed in from. */
  async #rememberDetectedTimezone(user: UserOutput, detectedTimezone: string | undefined): Promise<UserOutput> {
    const timezone = detectedTimezone && toIanaTimeZone(detectedTimezone);
    if (!timezone || user.timezonePickedAt || user.timezone === timezone) return user;

    return (await this.userRepository.updateBy({ id: user.id, timezonePickedAt: null }, { timezone }, { returning: true })) ?? user;
  }

  /**
   * Best effort on purpose: signup must not wait on the SDL secrets key service, so a sealing key
   * still cold when this runs leaves the user without a data key. `register-user` runs on every
   * login, so the next one creates it — but a key that never warms means no data keys at all, and
   * this error log is the only signal of that.
   */
  private async ensureDataKeyBestEffort(userId: string) {
    await this.dataKeyService.ensureDataKey({ userId }).catch(error => {
      this.logger.error({ event: "FAILED_TO_ENSURE_USER_DATA_KEY", id: userId, error });
    });
  }

  /** One transaction for the user row, its personal organization and the termination its verified address inherits, which Auth0 may report verified on any sign-in. */
  private async upsertUser(
    userDetails: UpdateUserInput,
    attempt = 0
  ): Promise<{ user: UserOutput; wasInserted: boolean; emailChanged: boolean; organization: OrganizationOutput }> {
    try {
      return await this.txService.transaction(async () => {
        const { user: upsertedUser, wasInserted, emailChanged } = await this.userRepository.upsertOnExternalIdConflict(userDetails);
        const user = await this.accountStatusService.terminateIfVerifiedEmailWasTerminated(upsertedUser);
        const organization = await this.personalOrganizationService.ensureForUser(user);

        return { user, wasInserted, emailChanged, organization };
      });
    } catch (error) {
      if (userDetails.username && isUniqueViolation(error) && getPostgresError(error)?.constraint_name?.includes("username") && attempt < 10) {
        return this.upsertUser(
          {
            ...userDetails,
            username: adjustUsername(userDetails.username)
          },
          attempt + 1
        );
      }

      throw error;
    }
  }

  async getUserByUsername(username: string): Promise<Pick<UserOutput, "username" | "bio"> | null> {
    const user = await this.userRepository.findOneBy({ username: username });

    if (!user) return null;

    return {
      username: user.username,
      bio: user.bio
    };
  }

  async updateUserDetails(
    userId: string,
    data: Pick<UserInput, "username" | "subscribedToNewsletter" | "bio" | "youtubeUsername" | "twitterUsername" | "githubUsername"> & {
      subscribedToProductUpdates?: boolean;
      timezone?: string;
    }
  ): Promise<void> {
    const user = await this.userRepository.findById(userId);
    assert(user, 404, "User settings not found: " + userId);

    const { subscribedToProductUpdates, timezone, ...details } = data;
    const changes: Partial<UserInput> = {
      ...details
    };

    if (subscribedToProductUpdates !== undefined) {
      changes.productUpdatesUnsubscribedAt = subscribedToProductUpdates ? null : user.productUpdatesUnsubscribedAt ?? new Date();
    }

    if (timezone) {
      changes.timezone = timezone;
      changes.timezonePickedAt = new Date();
    }

    const newUsername = data.username && user.username !== data.username ? data.username : undefined;

    if (newUsername) {
      const existingUser = await this.userRepository.findOneBy({ username: newUsername });
      assert(!existingUser, 422, `Username not available: ${newUsername} (${userId})`);
      changes.username = newUsername;
    }

    await this.txService.transaction(async () => {
      await this.userRepository.updateById(userId, changes);
      if (newUsername) await this.personalOrganizationService.renameToUsername({ id: userId, username: newUsername });
    });

    if (timezone && user.email) {
      await this.#shareTimezoneWithAlertEmails({ id: userId, userId: user.userId, email: user.email, timezone });
    }
  }

  /** The notifications service dates its alert emails with the timezone it keeps on the user's default channel. */
  async #shareTimezoneWithAlertEmails(user: { id: string; userId: string | null; email: string; timezone: string }): Promise<void> {
    await this.notificationService.createDefaultChannel(user).catch(error => {
      this.logger.error({ event: "FAILED_TO_SHARE_TIMEZONE_WITH_ALERT_EMAILS", id: user.id, error });
    });
  }

  async subscribeToNewsletter(userId: string) {
    await this.userRepository.updateById(userId, { subscribedToNewsletter: true });
  }

  async skipOnboarding(userId: string) {
    await this.userRepository.markOnboarded(userId);
  }

  async acceptFairUsePolicy(userId: string) {
    await this.userRepository.updateBy({ id: userId, fairUsePolicyAcceptedAt: null }, { fairUsePolicyAcceptedAt: new Date() });
  }

  async markGetStartedDismissed(userId: string) {
    await this.userRepository.updateBy({ id: userId, getStartedDismissedAt: null }, { getStartedDismissedAt: new Date() });
  }

  async markAgentSetupCopied(userId: string) {
    await this.userRepository.updateBy({ id: userId, agentSetupCopiedAt: null }, { agentSetupCopiedAt: new Date() });
  }

  async markGithubStarPrompted(userId: string) {
    await this.userRepository.updateBy({ id: userId, githubStarPromptedAt: null }, { githubStarPromptedAt: new Date() });
  }

  async markWhatsNewReleasesSeen(userId: string, releaseIds: string[]) {
    await this.userRepository.addWhatsNewSeenReleaseIds(userId, releaseIds);
  }
}

function adjustUsername(wantedUsername: string) {
  let baseUsername = wantedUsername.replace(/[^\w-]+/g, "");

  if (baseUsername.length < 3) {
    baseUsername = baseUsername.padEnd(10, "anonymous");
  } else if (baseUsername.length > 40) {
    baseUsername = baseUsername.slice(0, 40);
  }

  return baseUsername + randomInt(1000, 9999).toString();
}

type UpdateUserInput = Partial<{
  userId: string;
  username: string;
  email: string;
  emailVerified: boolean;
  subscribedToNewsletter: boolean;
  lastIp: string;
  lastUserAgent: string;
  lastFingerprint: string;
  lastBrowserId: string;
}>;

export interface RegisterUserInput {
  userId: string;
  wantedUsername: string;
  subscribedToNewsletter: boolean;
  timezone?: string;
  ip: string;
  userAgent: string;
  fingerprint: string;
  browserId?: string;
  location?: ClientLocation;
  referralCode?: string;
}
