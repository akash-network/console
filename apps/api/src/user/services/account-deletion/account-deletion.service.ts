import { createHash, randomBytes } from "crypto";
import { addMinutes, differenceInSeconds } from "date-fns";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories";
import { CustomerEmailSyncService } from "@src/billing/services/customer-email-sync/customer-email-sync.service";
import { type CreateLogger, JobQueueService, LOGGER_FACTORY, TxService } from "@src/core";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { FeedbackErasureService } from "@src/feedback/services/feedback-erasure/feedback-erasure.service";
import { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { accountDeletionConfirmationNotification } from "@src/notifications/services/notification-templates/account-deletion-confirmation-notification";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import {
  type AccountTeams,
  AccountTeamsService,
  type LockedTeamGoingWithAccount,
  type TeamGoingWithAccount
} from "@src/organization/services/account-teams/account-teams.service";
import { DepartedMemberAlertsService } from "@src/organization/services/departed-member-alerts/departed-member-alerts.service";
import { LAST_OWNER_ERROR_CODE } from "@src/organization/services/organization-member/organization-member.service";
import { TemplateRemovalRepository } from "@src/template-marketplace/repositories/template-removal/template-removal.repository";
import { AccountDeletionTokenRepository } from "@src/user/repositories/account-deletion-token/account-deletion-token.repository";
import { type UserOutput, UserRepository } from "@src/user/repositories/user/user.repository";
import { UserTemplateRepository } from "@src/user/repositories/user-template/user-template.repository";
import {
  type AccountDeletionEligibility,
  AccountDeletionEligibilityService
} from "@src/user/services/account-deletion-eligibility/account-deletion-eligibility.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { PURGE_DELETED_ACCOUNT_RETRY_OPTIONS, PurgeDeletedAccount } from "@src/user/services/purge-deleted-account/purge-deleted-account.handler";
import { TeamRecordRetentionService } from "@src/user/services/team-record-retention/team-record-retention.service";
import { WorkloadProbeEvidenceRepository } from "@src/workload-abuse/repositories/workload-probe-evidence/workload-probe-evidence.repository";
import { DeletedAccountAbuseLockService } from "@src/workload-abuse/services/deleted-account-abuse-lock/deleted-account-abuse-lock.service";
import { DeletedTrialAccountService } from "@src/workload-abuse/services/deleted-trial-account/deleted-trial-account.service";

export const DELETION_LINK_TTL_MINUTES = 15;
export const DELETION_LINK_RESEND_COOLDOWN_SECONDS = 60;

export const TEAM_GIT_DEPLOYMENTS_ERROR_CODE = "team_git_deployments";

type BlockReason = "active_deployments" | "balance_without_forfeit" | "last_owner" | "team_git_deployments";

export type AccountDeletionAssessment<Team extends TeamGoingWithAccount = TeamGoingWithAccount> = AccountDeletionEligibility & { teams: AccountTeams<Team> };

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@singleton()
export class AccountDeletionService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly tokenRepository: AccountDeletionTokenRepository,
    private readonly eligibilityService: AccountDeletionEligibilityService,
    private readonly userRepository: UserRepository,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userTemplateRepository: UserTemplateRepository,
    private readonly templateRemovalRepository: TemplateRemovalRepository,
    private readonly workloadProbeEvidenceRepository: WorkloadProbeEvidenceRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationMemberRepository: OrganizationMemberRepository,
    private readonly teamRecordRetentionService: TeamRecordRetentionService,
    private readonly departedMemberAlertsService: DepartedMemberAlertsService,
    private readonly feedbackErasureService: FeedbackErasureService,
    private readonly notificationService: NotificationService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    private readonly analyticsService: AnalyticsService,
    private readonly deploymentConfig: DeploymentConfigService,
    private readonly accountTeamsService: AccountTeamsService,
    private readonly deletedAccountAbuseLockService: DeletedAccountAbuseLockService,
    private readonly deletedTrialAccountService: DeletedTrialAccountService,
    private readonly accountStatusGuard: AccountStatusGuard,
    private readonly customerEmailSyncService: CustomerEmailSyncService,
    private readonly appRepository: AppRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: AccountDeletionService.name });
  }

  async initiate(user: UserOutput, input: { forfeitAcknowledged: boolean; ip?: string; userAgent?: string }): Promise<void> {
    await this.accountStatusGuard.assertMaySpend(user);
    await this.assertResendCooldownElapsed(user.id);

    const eligibility = await this.assess(user.id);
    this.assertNoActiveDeployments(user.id, eligibility);
    this.assertNoTeamLosesItsLastOwner(user.id, eligibility.teams.toTransfer);
    await this.assertNoGitDeploymentsLeftInTeams(user.id, eligibility.teams.goingWithAccount);

    if (eligibility.forfeitableBalanceUsd > 0 && !input.forfeitAcknowledged) {
      this.reportBlocked(user.id, "balance_without_forfeit");
      throw createError(400, "Deleting this account forfeits its remaining credits. Acknowledge the forfeit to continue.", {
        errorCode: "forfeit_acknowledgement_required",
        data: { balanceUsd: eligibility.forfeitableBalanceUsd }
      });
    }

    const token = randomBytes(32).toString("base64url");
    await this.tokenRepository.replaceForUser({
      userId: user.id,
      tokenHash: hashToken(token),
      acknowledgedForfeitUsd: input.forfeitAcknowledged ? eligibility.forfeitableBalanceUsd : 0,
      expiresAt: addMinutes(new Date(), DELETION_LINK_TTL_MINUTES)
    });
    await this.sendConfirmationEmail(user, token, eligibility.forfeitableBalanceUsd);

    this.logger.info({
      event: "ACCOUNT_DELETION_INITIATED",
      userId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
      forfeitAcknowledged: input.forfeitAcknowledged
    });
    this.analyticsService.track(user.id, "account_deletion_started", {
      forfeit_acknowledged: input.forfeitAcknowledged,
      had_balance: eligibility.forfeitableBalanceUsd > 0,
      is_trial: eligibility.isTrialing
    });
  }

  async confirm(input: { token: string; ip?: string }): Promise<void> {
    const record = await this.tokenRepository.findByTokenHash(hashToken(input.token));

    const user = record && (await this.userRepository.findById(record.userId));

    if (!record || !user) {
      this.logger.warn({ event: "ACCOUNT_DELETION_TOKEN_INVALID", reason: "missing", ip: input.ip });
      throw createError(400, "This deletion link is not valid. Request a new one from your account settings.", { errorCode: "invalid_deletion_token" });
    }

    if (record.expiresAt <= new Date()) {
      this.logger.warn({ event: "ACCOUNT_DELETION_TOKEN_INVALID", reason: "expired", userId: user.id, ip: input.ip });
      throw createError(400, "This deletion link has expired. Request a new one from your account settings.", { errorCode: "expired_deletion_token" });
    }

    const eligibility = await this.eraseAccount(user, record.acknowledgedForfeitUsd);

    if (!eligibility) return;

    this.logger.info({ event: "ACCOUNT_DELETION_CONFIRMED", userId: user.id });
    this.analyticsService.track(user.id, "account_deletion_confirmed", {
      had_balance: eligibility.forfeitableBalanceUsd > 0,
      is_trial: eligibility.isTrialing
    });
  }

  private async assertResendCooldownElapsed(userId: string): Promise<void> {
    const existing = await this.tokenRepository.findByUserId(userId);
    if (!existing) return;

    const secondsUntilResend = DELETION_LINK_RESEND_COOLDOWN_SECONDS - differenceInSeconds(new Date(), existing.createdAt);
    if (secondsUntilResend <= 0) return;

    throw createError(429, "A deletion link was just sent. Check your email or wait a minute before requesting another.", {
      errorCode: "account_deletion_cooldown",
      headers: { "Retry-After": String(secondsUntilResend) }
    });
  }

  private assertNoActiveDeployments(userId: string, eligibility: AccountDeletionEligibility): void {
    const { activeDeploymentDseqs } = eligibility;
    if (activeDeploymentDseqs.length === 0) return;

    this.reportBlocked(userId, "active_deployments");
    throw createError(409, "Close your active deployments before deleting your account.", {
      errorCode: "active_deployments",
      data: { activeDeploymentCount: activeDeploymentDseqs.length, dseqs: activeDeploymentDseqs }
    });
  }

  private assertNoTeamLosesItsLastOwner(userId: string, organizations: AccountDeletionAssessment["teams"]["toTransfer"]): void {
    if (organizations.length === 0) return;

    this.reportBlocked(userId, "last_owner");
    throw createError(409, "Transfer ownership of every team organization you are the last owner of before deleting your account.", {
      errorCode: LAST_OWNER_ERROR_CODE,
      data: { organizations }
    });
  }

  /** The database deletes an App with the member who created it, so one in a team that stays would vanish with its build history while its deployment keeps running. */
  private async assertNoGitDeploymentsLeftInTeams(userId: string, teamsGoingWithAccount: TeamGoingWithAccount[]): Promise<void> {
    const personalOrganization = await this.organizationRepository.findPersonalByUserId(userId);
    const organizationsGoingWithAccount = [...(personalOrganization ? [personalOrganization.id] : []), ...teamsGoingWithAccount.map(({ id }) => id)];
    const gitDeploymentCount = await this.appRepository.unscoped("account-deletion").countCreatedByOutside(userId, organizationsGoingWithAccount);
    if (gitDeploymentCount === 0) return;

    this.reportBlocked(userId, "team_git_deployments");
    throw createError(
      409,
      "Delete the Git deployments you created in team organizations before deleting your account. For a team you have left, ask one of its owners to delete them.",
      {
        errorCode: TEAM_GIT_DEPLOYMENTS_ERROR_CODE,
        data: { gitDeploymentCount }
      }
    );
  }

  private assertForfeitAcknowledged(userId: string, { forfeitableBalanceUsd }: AccountDeletionEligibility, acknowledgedForfeitUsd: number): void {
    if (forfeitableBalanceUsd <= acknowledgedForfeitUsd) return;

    this.reportBlocked(userId, "balance_without_forfeit");
    throw createError(409, "This account has more credits than were acknowledged when the deletion was requested. Request a new deletion link.", {
      errorCode: "forfeit_acknowledgement_required",
      data: { balanceUsd: forfeitableBalanceUsd }
    });
  }

  /** The teams the account owns alone are read as they stand, without holding them, for telling the owner what deleting it takes along. */
  async assess(userId: string): Promise<AccountDeletionAssessment> {
    const [personal, teams] = await Promise.all([
      this.eligibilityService.assess(userId),
      this.organizationMemberRepository.lockTeamsOwnedOnlyBy(userId).then(owned => this.accountTeamsService.assess(owned))
    ]);

    return withTeams(personal, teams);
  }

  /** The owner rows and teams it locks hold until the account is gone, so no co-owner steps down, nobody joins and no deposit or payment lands in between. */
  private async lockAndAssess(userId: string): Promise<AccountDeletionAssessment<LockedTeamGoingWithAccount>> {
    const teams = await this.accountTeamsService.lockAndAssess(await this.organizationMemberRepository.lockTeamsOwnedOnlyBy(userId));

    return withTeams(await this.eligibilityService.assess(userId), teams);
  }

  private reportBlocked(userId: string, reason: BlockReason): void {
    this.logger.info({ event: "ACCOUNT_DELETION_BLOCKED", userId, reason });
    this.analyticsService.track(userId, "account_deletion_blocked", { reason });
  }

  private async sendConfirmationEmail(user: UserOutput, token: string, forfeitedBalanceUsd: number): Promise<void> {
    const confirmUrl = `${this.deploymentConfig.get("DEPLOY_WEB_BASE_URL")}/user/confirm-delete#token=${token}`;

    try {
      await this.notificationService.createNotification(
        accountDeletionConfirmationNotification(user, { confirmUrl, expiresInMinutes: DELETION_LINK_TTL_MINUTES, forfeitedBalanceUsd })
      );
    } catch (error) {
      this.logger.error({ event: "ACCOUNT_DELETION_EMAIL_FAILED", userId: user.id, error });
      await this.tokenRepository.deleteByUserId(user.id).catch(cleanupError => {
        this.logger.error({ event: "ACCOUNT_DELETION_TOKEN_CLEANUP_FAILED", userId: user.id, error: cleanupError });
      });
      throw error;
    }
  }

  /** Templates, favorites, probe evidence and the personal organization have no foreign key that cascades them with the user row; the wallet row is kept, without owner, so its address stays on record. */
  private async eraseAccount(user: UserOutput, acknowledgedForfeitUsd: number): Promise<AccountDeletionAssessment | undefined> {
    return await this.txService.transaction(async () => {
      const lockedUser = await this.userRepository.findOneByAndLock({ id: user.id });
      if (!lockedUser) return undefined;

      await this.accountStatusGuard.assertMaySpend(lockedUser);

      const eligibility = await this.lockAndAssess(user.id);
      this.assertNoActiveDeployments(user.id, eligibility);
      this.assertNoTeamLosesItsLastOwner(user.id, eligibility.teams.toTransfer);
      await this.assertNoGitDeploymentsLeftInTeams(user.id, eligibility.teams.goingWithAccount);
      this.assertForfeitAcknowledged(user.id, eligibility, acknowledgedForfeitUsd);

      const userWallets = this.userWalletRepository.unscoped("account-deletion");
      const wallet = await userWallets.findOneByUserId(user.id);
      const personalOrganization = await this.organizationRepository.findPersonalByUserId(user.id);

      await this.teamRecordRetentionService.releaseFromTeams(lockedUser);
      if (lockedUser.userId) await this.templateRemovalRepository.keepRemovedPagesOf(await this.userTemplateRepository.deleteAllOwnedBy(lockedUser.userId));
      if (wallet) await this.workloadProbeEvidenceRepository.deleteByWalletId(wallet.id);
      await this.departedMemberAlertsService.stopEveryTeamAlertTo(user.id);
      await this.customerEmailSyncService.scheduleForTeamsOwnedBy(user.id);
      await this.feedbackErasureService.eraseAccountFeedback(user.id);
      await this.deletedAccountAbuseLockService.rememberLockOf(lockedUser, wallet);
      await this.deletedTrialAccountService.forgetRefusalsOf(lockedUser);
      await this.deletedTrialAccountService.remember(lockedUser, wallet);
      await this.userRepository.deleteById(user.id);
      if (wallet) await userWallets.detachFromOrganization(wallet.id);
      if (personalOrganization) await this.organizationRepository.deleteById(personalOrganization.id);

      await this.jobQueueService.enqueue(
        new PurgeDeletedAccount({
          userId: user.id,
          auth0UserId: lockedUser.userId,
          stripeCustomerId: lockedUser.stripeCustomerId,
          personalOrganizationId: personalOrganization?.id ?? null
        }),
        PURGE_DELETED_ACCOUNT_RETRY_OPTIONS
      );

      await this.accountTeamsService.eraseWithAccount(eligibility.teams.goingWithAccount, user.id);

      return eligibility;
    });
  }
}

/** One acknowledgement covers the account's credits and those of every team going with it, so the balances are summed to the cent. */
function withTeams<Team extends TeamGoingWithAccount>(personal: AccountDeletionEligibility, teams: AccountTeams<Team>): AccountDeletionAssessment<Team> {
  const balancesUsd = [personal.forfeitableBalanceUsd, ...teams.goingWithAccount.map(team => team.forfeitableBalanceUsd)];

  return {
    activeDeploymentDseqs: [...personal.activeDeploymentDseqs, ...teams.goingWithAccount.flatMap(team => team.activeDeploymentDseqs)],
    isTrialing: personal.isTrialing,
    forfeitableBalanceUsd: Math.round(balancesUsd.reduce((total, balanceUsd) => total + balanceUsd, 0) * 100) / 100,
    teams
  };
}
