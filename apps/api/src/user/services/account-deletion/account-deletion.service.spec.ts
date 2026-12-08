import { faker } from "@faker-js/faker";
import { createHash } from "crypto";
import { addMinutes, subMinutes, subSeconds } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import { mock, type MockProxy } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { CustomerEmailSyncService } from "@src/billing/services/customer-email-sync/customer-email-sync.service";
import type { CreateLogger, JobQueueService, TxService } from "@src/core";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { FeedbackErasureService } from "@src/feedback/services/feedback-erasure/feedback-erasure.service";
import type { AppRepository } from "@src/git-deployment/repositories/app/app.repository";
import type { CreateNotificationInput, NotificationService } from "@src/notifications/services/notification/notification.service";
import type { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import type { AccountTeamsService, LockedTeamGoingWithAccount, TeamReference } from "@src/organization/services/account-teams/account-teams.service";
import type { DepartedMemberAlertsService } from "@src/organization/services/departed-member-alerts/departed-member-alerts.service";
import type { RemovedTemplateRow, TemplateRemovalRepository } from "@src/template-marketplace/repositories/template-removal/template-removal.repository";
import type {
  AccountDeletionTokenOutput,
  AccountDeletionTokenRepository
} from "@src/user/repositories/account-deletion-token/account-deletion-token.repository";
import type { UserOutput, UserRepository } from "@src/user/repositories/user/user.repository";
import type { UserTemplateRepository } from "@src/user/repositories/user-template/user-template.repository";
import type {
  AccountDeletionEligibility,
  AccountDeletionEligibilityService
} from "@src/user/services/account-deletion-eligibility/account-deletion-eligibility.service";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { PURGE_DELETED_ACCOUNT_RETRY_OPTIONS, PurgeDeletedAccount } from "@src/user/services/purge-deleted-account/purge-deleted-account.handler";
import type { TeamRecordRetentionService } from "@src/user/services/team-record-retention/team-record-retention.service";
import type { WorkloadProbeEvidenceRepository } from "@src/workload-abuse/repositories/workload-probe-evidence/workload-probe-evidence.repository";
import type { DeletedAccountAbuseLockService } from "@src/workload-abuse/services/deleted-account-abuse-lock/deleted-account-abuse-lock.service";
import type { DeletedTrialAccountService } from "@src/workload-abuse/services/deleted-trial-account/deleted-trial-account.service";
import { AccountDeletionService, DELETION_LINK_TTL_MINUTES } from "./account-deletion.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createOrganization } from "@test/seeders/organization.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const DEPLOY_WEB_BASE_URL = "https://console.akash.network";
const CLEAN_ACCOUNT: AccountDeletionEligibility = { activeDeploymentDseqs: [], isTrialing: false, forfeitableBalanceUsd: 0 };

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

describe(AccountDeletionService.name, () => {
  describe("initiate", () => {
    it.each([
      { accountStatus: "suspended", errorCode: "account_suspended" },
      { accountStatus: "terminated", errorCode: "account_terminated" }
    ] as const)("rejects a $accountStatus user with $errorCode and sends no link", async ({ accountStatus, errorCode }) => {
      const { service, user, tokenRepository, notificationService } = setup({ user: { accountStatus } });

      await expect(service.initiate(user, { forfeitAcknowledged: true })).rejects.toMatchObject({ status: 403, errorCode });
      expect(tokenRepository.replaceForUser).not.toHaveBeenCalled();
      expect(notificationService.createNotification).not.toHaveBeenCalled();
    });

    it("stores a hash of the link token and emails the link", async () => {
      const { service, user, tokenRepository, notificationService } = setup();

      await service.initiate(user, { forfeitAcknowledged: false });

      const confirmUrl = sentConfirmUrl(notificationService);
      const token = new URLSearchParams(confirmUrl.hash.slice(1)).get("token")!;
      expect(`${confirmUrl.origin}${confirmUrl.pathname}${confirmUrl.search}`).toBe(`${DEPLOY_WEB_BASE_URL}/user/confirm-delete`);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(tokenRepository.replaceForUser).toHaveBeenCalledWith({
        userId: user.id,
        tokenHash: sha256(token),
        acknowledgedForfeitUsd: 0,
        expiresAt: expect.any(Date)
      });
    });

    it("makes the link expire after the deletion link lifetime", async () => {
      const { service, user, tokenRepository } = setup();
      const before = new Date();

      await service.initiate(user, { forfeitAcknowledged: false });

      const { expiresAt } = tokenRepository.replaceForUser.mock.calls[0][0];
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(addMinutes(before, DELETION_LINK_TTL_MINUTES).getTime());
      expect(expiresAt.getTime()).toBeLessThanOrEqual(addMinutes(new Date(), DELETION_LINK_TTL_MINUTES).getTime());
    });

    it("sends the email to the user who asked", async () => {
      const { service, user, notificationService } = setup();

      await service.initiate(user, { forfeitAcknowledged: false });

      expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: user.id, email: user.email } }));
    });

    it("records who started the deletion and from where", async () => {
      const { service, user, logger, analyticsService } = setup({ eligibility: { ...CLEAN_ACCOUNT, isTrialing: true } });

      await service.initiate(user, { forfeitAcknowledged: false, ip: "203.0.113.7", userAgent: "Mozilla/5.0" });

      expect(logger.info).toHaveBeenCalledWith({
        event: "ACCOUNT_DELETION_INITIATED",
        userId: user.id,
        ip: "203.0.113.7",
        userAgent: "Mozilla/5.0",
        forfeitAcknowledged: false
      });
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_started", {
        forfeit_acknowledged: false,
        had_balance: false,
        is_trial: true
      });
    });

    it("refuses an account with active deployments and names them", async () => {
      const { service, user, tokenRepository, notificationService, analyticsService, logger } = setup({
        eligibility: { ...CLEAN_ACCOUNT, activeDeploymentDseqs: ["101", "202"] }
      });

      await expect(service.initiate(user, { forfeitAcknowledged: true })).rejects.toMatchObject({
        status: 409,
        errorCode: "active_deployments",
        data: { activeDeploymentCount: 2, dseqs: ["101", "202"] }
      });

      expect(tokenRepository.replaceForUser).not.toHaveBeenCalled();
      expect(notificationService.createNotification).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "active_deployments" });
      expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_BLOCKED", userId: user.id, reason: "active_deployments" });
    });

    it("refuses the last owner of a team organization and names the team", async () => {
      const team = { id: faker.string.uuid(), name: "Acme" };
      const { service, user, tokenRepository, notificationService, analyticsService, logger, organizationMemberRepository } = setup({
        teamsOwnedOnlyByUser: [team]
      });

      await expect(service.initiate(user, { forfeitAcknowledged: true })).rejects.toMatchObject({
        status: 409,
        errorCode: "last_owner",
        data: { organizations: [team] }
      });

      expect(organizationMemberRepository.lockTeamsOwnedOnlyBy).toHaveBeenCalledWith(user.id);
      expect(tokenRepository.replaceForUser).not.toHaveBeenCalled();
      expect(notificationService.createNotification).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "last_owner" });
      expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_BLOCKED", userId: user.id, reason: "last_owner" });
    });

    it("refuses while the account created Git deployments in a team that stays, counting none in the organizations going with it", async () => {
      const team = teamGoingWithAccount();
      const { service, user, personalOrganization, appRepository, tokenRepository, notificationService, analyticsService, logger } = setup({
        teamsGoingWithAccount: [team],
        gitDeploymentsLeftInTeams: 2
      });

      await expect(service.initiate(user, { forfeitAcknowledged: true })).rejects.toMatchObject({
        status: 409,
        errorCode: "team_git_deployments",
        message:
          "Delete the Git deployments you created in team organizations before deleting your account. For a team you have left, ask one of its owners to delete them.",
        data: { gitDeploymentCount: 2 }
      });

      expect(appRepository.unscoped).toHaveBeenCalledWith("account-deletion");
      expect(appRepository.countCreatedByOutside).toHaveBeenCalledWith(user.id, [personalOrganization.id, team.id]);
      expect(tokenRepository.replaceForUser).not.toHaveBeenCalled();
      expect(notificationService.createNotification).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "team_git_deployments" });
      expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_BLOCKED", userId: user.id, reason: "team_git_deployments" });
    });

    it("counts the Git deployments of an account without a personal organization outside the teams going with it only", async () => {
      const team = teamGoingWithAccount();
      const { service, user, appRepository } = setup({ hasPersonalOrganization: false, teamsGoingWithAccount: [team] });

      await service.initiate(user, { forfeitAcknowledged: true });

      expect(appRepository.countCreatedByOutside).toHaveBeenCalledWith(user.id, [team.id]);
    });

    it("asks one acknowledgement for the credits of the account and of every team going with it", async () => {
      const { service, user, tokenRepository, notificationService, accountTeamsService, organizationMemberRepository } = setup({
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 0.1 },
        teamsGoingWithAccount: [teamGoingWithAccount({ forfeitableBalanceUsd: 0.2 })]
      });

      await expect(service.initiate(user, { forfeitAcknowledged: false })).rejects.toMatchObject({
        status: 400,
        errorCode: "forfeit_acknowledgement_required",
        data: { balanceUsd: 0.3 }
      });
      await service.initiate(user, { forfeitAcknowledged: true });

      expect(accountTeamsService.assess).toHaveBeenCalledWith(await organizationMemberRepository.lockTeamsOwnedOnlyBy.mock.results[0].value);
      expect(tokenRepository.replaceForUser).toHaveBeenCalledWith(expect.objectContaining({ acknowledgedForfeitUsd: 0.3 }));
      expect(sentNotification(notificationService).payload.description).toContain("$0.30");
    });

    it("refuses while a team going with the account still runs a deployment, counting it with the account's own", async () => {
      const { service, user } = setup({
        eligibility: { ...CLEAN_ACCOUNT, activeDeploymentDseqs: ["101"] },
        teamsGoingWithAccount: [teamGoingWithAccount({ activeDeploymentDseqs: ["303"] })]
      });

      await expect(service.initiate(user, { forfeitAcknowledged: true })).rejects.toMatchObject({
        status: 409,
        errorCode: "active_deployments",
        data: { activeDeploymentCount: 2, dseqs: ["101", "303"] }
      });
    });

    it("refuses an account with credits until the forfeit is acknowledged", async () => {
      const { service, user, tokenRepository, analyticsService } = setup({ eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 12.5 } });

      await expect(service.initiate(user, { forfeitAcknowledged: false })).rejects.toMatchObject({
        status: 400,
        errorCode: "forfeit_acknowledgement_required",
        data: { balanceUsd: 12.5 }
      });

      expect(tokenRepository.replaceForUser).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "balance_without_forfeit" });
    });

    it("sends the link for an account with credits once the forfeit is acknowledged, naming the amount", async () => {
      const { service, user, tokenRepository, notificationService, analyticsService } = setup({
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 12.5 }
      });

      await service.initiate(user, { forfeitAcknowledged: true });

      expect(tokenRepository.replaceForUser).toHaveBeenCalledWith(expect.objectContaining({ acknowledgedForfeitUsd: 12.5 }));
      expect(sentNotification(notificationService).payload.description).toContain("$12.50");
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_started", {
        forfeit_acknowledged: true,
        had_balance: true,
        is_trial: false
      });
    });

    it("acknowledges nothing to forfeit for an account without credits, whatever the request says", async () => {
      const { service, user, tokenRepository } = setup();

      await service.initiate(user, { forfeitAcknowledged: true });

      expect(tokenRepository.replaceForUser).toHaveBeenCalledWith(expect.objectContaining({ acknowledgedForfeitUsd: 0 }));
    });

    it("refuses another link within a minute of the last one and says when to retry", async () => {
      const { service, user, eligibilityService, notificationService } = setup({ existingToken: { createdAt: subSeconds(new Date(), 10) } });

      const error = await service.initiate(user, { forfeitAcknowledged: false }).catch(error => error);

      expect(error).toMatchObject({ status: 429, errorCode: "account_deletion_cooldown" });
      expect(Number(error.headers["Retry-After"])).toBeGreaterThanOrEqual(49);
      expect(Number(error.headers["Retry-After"])).toBeLessThanOrEqual(50);
      expect(eligibilityService.assess).not.toHaveBeenCalled();
      expect(notificationService.createNotification).not.toHaveBeenCalled();
    });

    it("sends a new link once the cooldown has passed", async () => {
      const { service, user, notificationService } = setup({ existingToken: { createdAt: subSeconds(new Date(), 61) } });

      await service.initiate(user, { forfeitAcknowledged: false });

      expect(notificationService.createNotification).toHaveBeenCalledTimes(1);
    });

    it("still reports the email failure when withdrawing the link fails too", async () => {
      const failure = new Error("notifications unavailable");
      const cleanupFailure = new Error("database unavailable");
      const { service, user, tokenRepository, logger } = setup({ emailFails: failure });
      tokenRepository.deleteByUserId.mockRejectedValue(cleanupFailure);

      await expect(service.initiate(user, { forfeitAcknowledged: false })).rejects.toBe(failure);

      expect(logger.error).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_EMAIL_FAILED", userId: user.id, error: failure });
      expect(logger.error).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_TOKEN_CLEANUP_FAILED", userId: user.id, error: cleanupFailure });
    });

    it("withdraws the link and reports the failure when the email cannot be sent", async () => {
      const failure = new Error("notifications unavailable");
      const { service, user, tokenRepository, logger, analyticsService } = setup({ emailFails: failure });

      await expect(service.initiate(user, { forfeitAcknowledged: false })).rejects.toBe(failure);

      expect(tokenRepository.deleteByUserId).toHaveBeenCalledWith(user.id);
      expect(logger.error).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_EMAIL_FAILED", userId: user.id, error: failure });
      expect(analyticsService.track).not.toHaveBeenCalledWith(user.id, "account_deletion_started", expect.anything());
    });
  });

  describe("confirm", () => {
    it.each([
      { accountStatus: "suspended", errorCode: "account_suspended" },
      { accountStatus: "terminated", errorCode: "account_terminated" }
    ] as const)("rejects a $accountStatus user with $errorCode and deletes nothing", async ({ accountStatus, errorCode }) => {
      const { service, userRepository, jobQueueService } = setup({ user: { accountStatus }, storedToken: {} });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 403, errorCode });
      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("deletes the account the link was sent for and queues the cleanup outside the database", async () => {
      const wallet = createUserWallet();
      const {
        service,
        user,
        userRepository,
        userWalletRepository,
        userTemplateRepository,
        workloadProbeEvidenceRepository,
        jobQueueService,
        txService,
        personalOrganization
      } = setup({
        wallet,
        storedToken: {}
      });

      await service.confirm({ token: "link-token" });

      expect(txService.transaction).toHaveBeenCalledTimes(1);
      expect(userRepository.findOneByAndLock).toHaveBeenCalledWith({ id: user.id });
      expect(userTemplateRepository.deleteAllOwnedBy).toHaveBeenCalledWith(user.userId);
      expect(userWalletRepository.unscoped).toHaveBeenCalledWith("account-deletion");
      expect(workloadProbeEvidenceRepository.deleteByWalletId).toHaveBeenCalledWith(wallet.id);
      expect(userRepository.deleteById).toHaveBeenCalledWith(user.id);
      expect(userWalletRepository.detachFromOrganization).toHaveBeenCalledWith(wallet.id);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new PurgeDeletedAccount({
          userId: user.id,
          auth0UserId: user.userId,
          stripeCustomerId: user.stripeCustomerId,
          personalOrganizationId: personalOrganization.id
        }),
        PURGE_DELETED_ACCOUNT_RETRY_OPTIONS
      );
    });

    it("hands the templates it deleted on, so the once-public ones keep their removed page", async () => {
      const deletedTemplates = [{ id: faker.string.uuid(), title: "Llama 3.1 Chat", publishedAt: new Date(), removedAt: null }];
      const { service, user, userTemplateRepository, templateRemovalRepository } = setup({ storedToken: {}, deletedTemplates });

      await service.confirm({ token: "link-token" });

      expect(userTemplateRepository.deleteAllOwnedBy).toHaveBeenCalledWith(user.userId);
      expect(templateRemovalRepository.keepRemovedPagesOf).toHaveBeenCalledWith(deletedTemplates);
    });

    it("keeps the records the member wrote for team organizations before the user row cascades and the templates go", async () => {
      const { service, user, userRepository, userTemplateRepository, teamRecordRetentionService } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(teamRecordRetentionService.releaseFromTeams).toHaveBeenCalledWith(user);
      expect(teamRecordRetentionService.releaseFromTeams.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
      expect(teamRecordRetentionService.releaseFromTeams.mock.invocationCallOrder[0]).toBeLessThan(
        userTemplateRepository.deleteAllOwnedBy.mock.invocationCallOrder[0]
      );
    });

    it("stops every team's alerts to the member before the user row cascades their memberships away", async () => {
      const { service, user, userRepository, departedMemberAlertsService } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(departedMemberAlertsService.stopEveryTeamAlertTo).toHaveBeenCalledWith(user.id);
      expect(departedMemberAlertsService.stopEveryTeamAlertTo.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("queues a Stripe customer email sync for the teams the account co-owns before the user row cascades their memberships away", async () => {
      const { service, user, userRepository, customerEmailSyncService } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(customerEmailSyncService.scheduleForTeamsOwnedBy).toHaveBeenCalledWith(user.id);
      expect(customerEmailSyncService.scheduleForTeamsOwnedBy.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("erases the member's feedback before the user row cascades it away", async () => {
      const { service, user, userRepository, feedbackErasureService } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(feedbackErasureService.eraseAccountFeedback).toHaveBeenCalledWith(user.id);
      expect(feedbackErasureService.eraseAccountFeedback.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("remembers the abuse lock of the account's wallet before the user row goes", async () => {
      const wallet = createUserWallet({ abuseLockedAt: new Date(), abuseLockedReason: "workload_abuse" });
      const { service, user, userRepository, deletedAccountAbuseLockService } = setup({ wallet, storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(deletedAccountAbuseLockService.rememberLockOf).toHaveBeenCalledWith(user, wallet);
      expect(deletedAccountAbuseLockService.rememberLockOf.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("hands the account and its wallet to the deleted trial record before the user row goes", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, user, userRepository, deletedTrialAccountService } = setup({ wallet, storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(deletedTrialAccountService.remember).toHaveBeenCalledWith(user, wallet);
      expect(deletedTrialAccountService.remember.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("clears the account from the deleted trial records it was refused over before the user row goes", async () => {
      const { service, user, userRepository, deletedTrialAccountService } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(deletedTrialAccountService.forgetRefusalsOf).toHaveBeenCalledWith(user);
      expect(deletedTrialAccountService.forgetRefusalsOf.mock.invocationCallOrder[0]).toBeLessThan(userRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("checks the team owners once the user row is locked, inside the erasing transaction", async () => {
      const { service, user, userRepository, organizationMemberRepository, txService } = setup({ storedToken: {} });
      txService.transaction.mockImplementation(async callback => {
        expect(organizationMemberRepository.lockTeamsOwnedOnlyBy).not.toHaveBeenCalled();
        return await callback();
      });

      await service.confirm({ token: "link-token" });

      expect(organizationMemberRepository.lockTeamsOwnedOnlyBy).toHaveBeenCalledWith(user.id);
      expect(userRepository.findOneByAndLock.mock.invocationCallOrder[0]).toBeLessThan(
        organizationMemberRepository.lockTeamsOwnedOnlyBy.mock.invocationCallOrder[0]
      );
    });

    it("erases nothing while the account is the last owner of a team organization", async () => {
      const team = { id: faker.string.uuid(), name: "Acme" };
      const {
        service,
        user,
        userRepository,
        userTemplateRepository,
        teamRecordRetentionService,
        departedMemberAlertsService,
        feedbackErasureService,
        jobQueueService,
        analyticsService
      } = setup({
        storedToken: {},
        teamsOwnedOnlyByUser: [team]
      });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 409, errorCode: "last_owner", data: { organizations: [team] } });

      expect(userTemplateRepository.deleteAllOwnedBy).not.toHaveBeenCalled();
      expect(teamRecordRetentionService.releaseFromTeams).not.toHaveBeenCalled();
      expect(departedMemberAlertsService.stopEveryTeamAlertTo).not.toHaveBeenCalled();
      expect(feedbackErasureService.eraseAccountFeedback).not.toHaveBeenCalled();
      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "last_owner" });
      expect(analyticsService.track).not.toHaveBeenCalledWith(user.id, "account_deletion_confirmed", expect.anything());
    });

    it("refuses at the link while the account created Git deployments in a team that stays, before erasing anything", async () => {
      const { service, user, userRepository, teamRecordRetentionService, jobQueueService, analyticsService } = setup({
        storedToken: {},
        gitDeploymentsLeftInTeams: 1
      });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({
        status: 409,
        errorCode: "team_git_deployments",
        data: { gitDeploymentCount: 1 }
      });

      expect(teamRecordRetentionService.releaseFromTeams).not.toHaveBeenCalled();
      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "team_git_deployments" });
    });

    it("assesses the account and locks and assesses its teams only once the user row is locked, then deletes the teams going with it last", async () => {
      const teams = [teamGoingWithAccount(), teamGoingWithAccount()];
      const { service, user, userRepository, eligibilityService, accountTeamsService, organizationMemberRepository, jobQueueService, txService } = setup({
        storedToken: {},
        teamsGoingWithAccount: teams
      });
      txService.transaction.mockImplementation(async callback => {
        expect(eligibilityService.assess).not.toHaveBeenCalled();
        return await callback();
      });

      await service.confirm({ token: "link-token" });

      expect(accountTeamsService.lockAndAssess).toHaveBeenCalledWith(await organizationMemberRepository.lockTeamsOwnedOnlyBy.mock.results[0].value);
      expect(accountTeamsService.eraseWithAccount).toHaveBeenCalledWith(teams, user.id);
      expect(userRepository.findOneByAndLock.mock.invocationCallOrder[0]).toBeLessThan(accountTeamsService.lockAndAssess.mock.invocationCallOrder[0]);
      expect(accountTeamsService.lockAndAssess.mock.invocationCallOrder[0]).toBeLessThan(eligibilityService.assess.mock.invocationCallOrder[0]);
      expect(accountTeamsService.eraseWithAccount.mock.invocationCallOrder[0]).toBeGreaterThan(jobQueueService.enqueue.mock.invocationCallOrder[0]);
    });

    it("refuses when a team going with the account holds credits beyond what the link acknowledged", async () => {
      const { service, userRepository, accountTeamsService } = setup({
        storedToken: { acknowledgedForfeitUsd: 5 },
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 5 },
        teamsGoingWithAccount: [teamGoingWithAccount({ forfeitableBalanceUsd: 2 })]
      });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({
        status: 409,
        message: "This account has more credits than were acknowledged when the deletion was requested. Request a new deletion link.",
        errorCode: "forfeit_acknowledgement_required",
        data: { balanceUsd: 7 }
      });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(accountTeamsService.eraseWithAccount).not.toHaveBeenCalled();
    });

    it("refuses while a team going with the account still runs a deployment", async () => {
      const { service, accountTeamsService } = setup({ storedToken: {}, teamsGoingWithAccount: [teamGoingWithAccount({ activeDeploymentDseqs: ["404"] })] });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 409, errorCode: "active_deployments", data: { dseqs: ["404"] } });

      expect(accountTeamsService.eraseWithAccount).not.toHaveBeenCalled();
    });

    it("looks the link up by the hash of its token", async () => {
      const { service, tokenRepository } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(tokenRepository.findByTokenHash).toHaveBeenCalledWith(sha256("link-token"));
    });

    it("reports the confirmation once the account is erased", async () => {
      const { service, user, analyticsService, logger } = setup({ storedToken: {}, eligibility: { ...CLEAN_ACCOUNT, isTrialing: true } });

      await service.confirm({ token: "link-token" });

      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_confirmed", { had_balance: false, is_trial: true });
      expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_CONFIRMED", userId: user.id });
    });

    it("skips the template cleanup for a user without an Auth0 id", async () => {
      const { service, user, userTemplateRepository, jobQueueService, personalOrganization } = setup({ storedToken: {}, user: { userId: null } });

      await service.confirm({ token: "link-token" });

      expect(userTemplateRepository.deleteAllOwnedBy).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new PurgeDeletedAccount({
          userId: user.id,
          auth0UserId: null,
          stripeCustomerId: user.stripeCustomerId,
          personalOrganizationId: personalOrganization.id
        }),
        PURGE_DELETED_ACCOUNT_RETRY_OPTIONS
      );
    });

    it("skips the probe evidence cleanup for a user without a wallet", async () => {
      const { service, workloadProbeEvidenceRepository, userRepository } = setup({ storedToken: {}, wallet: null });

      await service.confirm({ token: "link-token" });

      expect(workloadProbeEvidenceRepository.deleteByWalletId).not.toHaveBeenCalled();
      expect(userRepository.deleteById).toHaveBeenCalled();
    });

    it("deletes the user's personal organization once the user row is gone", async () => {
      const { service, user, personalOrganization, organizationRepository, userRepository } = setup({ storedToken: {} });

      await service.confirm({ token: "link-token" });

      expect(organizationRepository.findPersonalByUserId).toHaveBeenCalledWith(user.id);
      expect(organizationRepository.deleteById).toHaveBeenCalledWith(personalOrganization.id);
      expect(userRepository.deleteById.mock.invocationCallOrder[0]).toBeLessThan(organizationRepository.deleteById.mock.invocationCallOrder[0]);
    });

    it("skips the organization cleanup for a user without a personal organization", async () => {
      const { service, user, organizationRepository, userRepository, jobQueueService } = setup({ storedToken: {}, hasPersonalOrganization: false });

      await service.confirm({ token: "link-token" });

      expect(organizationRepository.deleteById).not.toHaveBeenCalled();
      expect(userRepository.deleteById).toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new PurgeDeletedAccount({ userId: user.id, auth0UserId: user.userId, stripeCustomerId: user.stripeCustomerId, personalOrganizationId: null }),
        PURGE_DELETED_ACCOUNT_RETRY_OPTIONS
      );
    });

    it("does nothing when a concurrent confirmation already deleted the user", async () => {
      const { service, userRepository, jobQueueService, analyticsService, logger } = setup({ storedToken: {}, lockedUserGone: true });

      await service.confirm({ token: "link-token" });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalledWith(expect.anything(), "account_deletion_confirmed", expect.anything());
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "ACCOUNT_DELETION_CONFIRMED" }));
    });

    it("refuses a token no link was issued for and logs the attempt", async () => {
      const { service, userRepository, logger } = setup({ storedToken: null });

      await expect(service.confirm({ token: "guessed-token", ip: "203.0.113.7" })).rejects.toMatchObject({ status: 400, errorCode: "invalid_deletion_token" });

      expect(logger.warn).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_TOKEN_INVALID", reason: "missing", ip: "203.0.113.7" });
      expect(userRepository.deleteById).not.toHaveBeenCalled();
    });

    it("refuses a link whose user is already gone", async () => {
      const { service, userRepository } = setup({ storedToken: {}, userGone: true });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 400, errorCode: "invalid_deletion_token" });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
    });

    it("refuses an expired link and logs the attempt", async () => {
      const { service, user, userRepository, logger } = setup({ storedToken: { expiresAt: subMinutes(new Date(), 1) } });

      await expect(service.confirm({ token: "link-token", ip: "203.0.113.7" })).rejects.toMatchObject({ status: 400, errorCode: "expired_deletion_token" });

      expect(logger.warn).toHaveBeenCalledWith({ event: "ACCOUNT_DELETION_TOKEN_INVALID", reason: "expired", userId: user.id, ip: "203.0.113.7" });
      expect(userRepository.deleteById).not.toHaveBeenCalled();
    });

    it("refuses while the account still has active deployments", async () => {
      const { service, userRepository, analyticsService, user } = setup({ storedToken: {}, eligibility: { ...CLEAN_ACCOUNT, activeDeploymentDseqs: ["101"] } });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 409, errorCode: "active_deployments" });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "active_deployments" });
    });

    it("refuses when credits appeared after a link that did not acknowledge a forfeit", async () => {
      const { service, user, userRepository, analyticsService } = setup({
        storedToken: { acknowledgedForfeitUsd: 0 },
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 5 }
      });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({
        status: 409,
        errorCode: "forfeit_acknowledgement_required",
        data: { balanceUsd: 5 }
      });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_blocked", { reason: "balance_without_forfeit" });
    });

    it("refuses when the credits grew past the amount the link acknowledged", async () => {
      const { service, userRepository } = setup({ storedToken: { acknowledgedForfeitUsd: 5 }, eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 500 } });

      await expect(service.confirm({ token: "link-token" })).rejects.toMatchObject({ status: 409, errorCode: "forfeit_acknowledgement_required" });

      expect(userRepository.deleteById).not.toHaveBeenCalled();
    });

    it("deletes an account whose credits shrank since the link acknowledged them", async () => {
      const { service, user, userRepository } = setup({
        storedToken: { acknowledgedForfeitUsd: 5 },
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 3 }
      });

      await service.confirm({ token: "link-token" });

      expect(userRepository.deleteById).toHaveBeenCalledWith(user.id);
    });

    it("deletes an account with credits when its link acknowledged the forfeit", async () => {
      const { service, user, userRepository, analyticsService } = setup({
        storedToken: { acknowledgedForfeitUsd: 5 },
        eligibility: { ...CLEAN_ACCOUNT, forfeitableBalanceUsd: 5 }
      });

      await service.confirm({ token: "link-token" });

      expect(userRepository.deleteById).toHaveBeenCalledWith(user.id);
      expect(analyticsService.track).toHaveBeenCalledWith(user.id, "account_deletion_confirmed", { had_balance: true, is_trial: false });
    });
  });

  describe("assess", () => {
    it("adds the teams going with the account to its own deployments and credits, and names the teams to transfer", async () => {
      const toTransfer = { id: faker.string.uuid(), name: "Acme" };
      const team = teamGoingWithAccount({ activeDeploymentDseqs: ["9"], forfeitableBalanceUsd: 1.25 });
      const { service, user } = setup({
        eligibility: { activeDeploymentDseqs: ["8"], isTrialing: true, forfeitableBalanceUsd: 2 },
        teamsOwnedOnlyByUser: [toTransfer],
        teamsGoingWithAccount: [team]
      });

      expect(await service.assess(user.id)).toEqual({
        activeDeploymentDseqs: ["8", "9"],
        isTrialing: true,
        forfeitableBalanceUsd: 3.25,
        teams: { goingWithAccount: [team], toTransfer: [toTransfer] }
      });
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: AccountDeletionService.name });
  });

  function teamGoingWithAccount(overrides: Partial<LockedTeamGoingWithAccount> = {}): LockedTeamGoingWithAccount {
    const id = faker.string.uuid();

    return { id, name: faker.company.name(), activeDeploymentDseqs: [], forfeitableBalanceUsd: 0, locked: { id, wallet: undefined }, ...overrides };
  }

  function sentNotification(notificationService: MockProxy<NotificationService>): CreateNotificationInput {
    return notificationService.createNotification.mock.calls[0][0];
  }

  function sentConfirmUrl(notificationService: MockProxy<NotificationService>): URL {
    return new URL(sentNotification(notificationService).payload.actions![0].url);
  }

  function setup(
    input: {
      user?: Partial<UserOutput>;
      wallet?: ReturnType<typeof createUserWallet> | null;
      eligibility?: AccountDeletionEligibility;
      existingToken?: Partial<AccountDeletionTokenOutput>;
      storedToken?: Partial<AccountDeletionTokenOutput> | null;
      userGone?: boolean;
      lockedUserGone?: boolean;
      emailFails?: Error;
      hasPersonalOrganization?: boolean;
      teamsOwnedOnlyByUser?: { id: string; name: string }[];
      teamsGoingWithAccount?: LockedTeamGoingWithAccount[];
      deletedTemplates?: RemovedTemplateRow[];
      gitDeploymentsLeftInTeams?: number;
    } = {}
  ) {
    const user = createUser(input.user);
    const wallet = input.wallet === null ? undefined : input.wallet ?? createUserWallet({ userId: user.id });
    const personalOrganization = createOrganization({ type: "personal", createdByUserId: user.id });
    const tokenFor = (overrides: Partial<AccountDeletionTokenOutput>): AccountDeletionTokenOutput => ({
      id: faker.string.uuid(),
      userId: user.id,
      tokenHash: sha256("link-token"),
      acknowledgedForfeitUsd: 0,
      expiresAt: addMinutes(new Date(), 10),
      createdAt: new Date(),
      ...overrides
    });

    const tokenRepository = mock<AccountDeletionTokenRepository>();
    tokenRepository.findByUserId.mockResolvedValue(input.existingToken ? tokenFor(input.existingToken) : undefined);
    tokenRepository.findByTokenHash.mockResolvedValue(input.storedToken ? tokenFor(input.storedToken) : undefined);
    tokenRepository.replaceForUser.mockImplementation(async token => tokenFor(token));
    tokenRepository.deleteByUserId.mockResolvedValue(undefined);

    const eligibilityService = mock<AccountDeletionEligibilityService>();
    eligibilityService.assess.mockResolvedValue(input.eligibility ?? CLEAN_ACCOUNT);

    const userRepository = mock<UserRepository>();
    userRepository.findById.mockResolvedValue(input.userGone ? undefined : user);
    userRepository.findOneByAndLock.mockResolvedValue(input.lockedUserGone ? undefined : user);

    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findOneByUserId.mockResolvedValue(wallet);
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);

    const userTemplateRepository = mock<UserTemplateRepository>();
    userTemplateRepository.deleteAllOwnedBy.mockResolvedValue(input.deletedTemplates ?? []);
    const templateRemovalRepository = mock<TemplateRemovalRepository>();
    const workloadProbeEvidenceRepository = mock<WorkloadProbeEvidenceRepository>();
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findPersonalByUserId.mockResolvedValue(input.hasPersonalOrganization === false ? undefined : personalOrganization);
    const organizationMemberRepository = mock<OrganizationMemberRepository>();
    organizationMemberRepository.lockTeamsOwnedOnlyBy.mockResolvedValue(input.teamsOwnedOnlyByUser ?? []);
    const teamRecordRetentionService = mock<TeamRecordRetentionService>();
    const departedMemberAlertsService = mock<DepartedMemberAlertsService>();
    const customerEmailSyncService = mock<CustomerEmailSyncService>();
    const feedbackErasureService = mock<FeedbackErasureService>();

    const notificationService = mock<NotificationService>();
    if (input.emailFails) notificationService.createNotification.mockRejectedValue(input.emailFails);

    const jobQueueService = mock<JobQueueService>();
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async callback => await callback());

    const analyticsService = mock<AnalyticsService>();

    const deploymentConfig = mockConfigService<DeploymentConfigService>({ DEPLOY_WEB_BASE_URL });
    const accountTeamsService = mock<AccountTeamsService>();
    const teamsOf = (owned: TeamReference[]) => ({ goingWithAccount: input.teamsGoingWithAccount ?? [], toTransfer: owned });
    accountTeamsService.assess.mockImplementation(async owned => teamsOf(owned));
    accountTeamsService.lockAndAssess.mockImplementation(async owned => teamsOf(owned));
    const deletedAccountAbuseLockService = mock<DeletedAccountAbuseLockService>();
    const deletedTrialAccountService = mock<DeletedTrialAccountService>();
    const appRepository = mock<AppRepository>();
    appRepository.unscoped.mockReturnValue(appRepository);
    appRepository.countCreatedByOutside.mockResolvedValue(input.gitDeploymentsLeftInTeams ?? 0);
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new AccountDeletionService(
      tokenRepository,
      eligibilityService,
      userRepository,
      userWalletRepository,
      userTemplateRepository,
      templateRemovalRepository,
      workloadProbeEvidenceRepository,
      organizationRepository,
      organizationMemberRepository,
      teamRecordRetentionService,
      departedMemberAlertsService,
      feedbackErasureService,
      notificationService,
      jobQueueService,
      txService,
      analyticsService,
      deploymentConfig,
      accountTeamsService,
      deletedAccountAbuseLockService,
      deletedTrialAccountService,
      new AccountStatusGuard(userRepository, mock<AccountStatusService>({ findUserReasonOf: vi.fn().mockResolvedValue(null) })),
      customerEmailSyncService,
      appRepository,
      createLogger
    );

    return {
      service,
      user,
      personalOrganization,
      appRepository,
      tokenRepository,
      eligibilityService,
      userRepository,
      userWalletRepository,
      userTemplateRepository,
      templateRemovalRepository,
      workloadProbeEvidenceRepository,
      organizationRepository,
      organizationMemberRepository,
      teamRecordRetentionService,
      departedMemberAlertsService,
      customerEmailSyncService,
      feedbackErasureService,
      notificationService,
      jobQueueService,
      txService,
      analyticsService,
      accountTeamsService,
      deletedAccountAbuseLockService,
      deletedTrialAccountService,
      logger,
      createLogger
    };
  }
});
