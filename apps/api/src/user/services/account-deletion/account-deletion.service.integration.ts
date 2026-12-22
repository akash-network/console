import { faker } from "@faker-js/faker";
import { createHash } from "crypto";
import { addMinutes, subHours } from "date-fns";
import { eq, inArray, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import nock from "nock";
import { setTimeout as delay } from "node:timers/promises";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeploymentDepositRepository } from "@src/billing/repositories/deployment-deposit/deployment-deposit.repository";
import { SyncStripeCustomerEmailHandler } from "@src/billing/services/customer-email-sync/sync-stripe-customer-email.handler";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { DenomExchangeService } from "@src/chain/services/denom-exchange/denom-exchange.service";
import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationRole } from "@src/organization/model-schemas/organization-member/organization-member.schema";
import { OrganizationActivityRepository } from "@src/organization/repositories/organization-activity/organization-activity.repository";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import {
  StopTeamAlertsToDepartedMember,
  StopTeamAlertsToDepartedMemberHandler
} from "@src/organization/services/departed-member-alerts/stop-team-alerts-to-departed-member.handler";
import { OrganizationMemberService } from "@src/organization/services/organization-member/organization-member.service";
import { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import {
  TeamOrganizationDeleted,
  TeamOrganizationDeletedHandler
} from "@src/organization/services/team-organization-deleted/team-organization-deleted.handler";
import { TemplateRemovalRepository } from "@src/template-marketplace/repositories/template-removal/template-removal.repository";
import { AccountDeletionTokenRepository } from "@src/user/repositories/account-deletion-token/account-deletion-token.repository";
import { UserTemplateRepository } from "@src/user/repositories/user-template/user-template.repository";
import { PurgeDeletedAccount, PurgeDeletedAccountHandler } from "@src/user/services/purge-deleted-account/purge-deleted-account.handler";
import { ABUSE_LOCK_REASON, DELETED_TRIAL_ACCOUNT_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import { ReviewRefusedTrial, ReviewRefusedTrialHandler } from "@src/workload-abuse/services/review-refused-trial/review-refused-trial.handler";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import { AccountDeletionService } from "./account-deletion.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { findDeploymentDeposit, seedDeploymentDeposit } from "@test/seeders/db/deployment-deposit.seeder";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedAssistantConsent, seedAssistantConversation, seedFeedbackSubmission, seedFeedbackTheme } from "@test/seeders/db/feedback.seeder";
import { seedApp } from "@test/seeders/db/git-deployment.seeder";
import { seedOrganizationActivity, seedOrganizationInvitation, seedOrganizationMember, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { findStoredTemplate, seedTemplate as seedStoredTemplate, seedTemplateVersion } from "@test/seeders/db/template.seeder";
import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { seedWalletSetting } from "@test/seeders/db/wallet-setting.seeder";
import { createDeploymentGrantResponseSeed } from "@test/seeders/deployment-grant-response.seeder";
import { createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";
import { findJobRows, useJobWorkers } from "@test/services/job-queue-harness";
import { holdTransaction, waitForLockWait } from "@test/services/lock-wait";

const DEPLOYMENT_LIST_PATH = "/akash/deployment/v1beta4/deployments/list";

type SeededTeam = Awaited<ReturnType<typeof seedOrganizationWithOwner>>;

const jobWorkers = useJobWorkers(() => [
  container.resolve(PurgeDeletedAccountHandler),
  container.resolve(StopTeamAlertsToDepartedMemberHandler),
  container.resolve(SyncStripeCustomerEmailHandler),
  container.resolve(TeamOrganizationDeletedHandler),
  container.resolve(ReviewRefusedTrialHandler)
]);

describe(AccountDeletionService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  it("erases every row the account owns and nothing anyone else owns", async () => {
    const { service, db, account, bystander, token, answerActiveDeployments, countRowsOwnedBy } = await setup();
    answerActiveDeployments([]);

    await service.confirm({ token });

    expect(await countRowsOwnedBy(account)).toEqual({
      users: 0,
      userWallets: 0,
      walletSettings: 0,
      deploymentSettings: 0,
      apiKeys: 0,
      emailVerificationCodes: 0,
      paymentMethods: 0,
      stripeTransactions: 0,
      hardwareRequests: 0,
      feedbackSubmissions: 0,
      assistantConsents: 0,
      assistantConversations: 0,
      workloadAbuseDetections: 0,
      workloadProbeEvidence: 0,
      accountDeletionTokens: 0,
      templates: 0,
      templateFavorites: 0,
      organizations: 0,
      organizationMembers: 0,
      projects: 0
    });
    expect(await countRowsOwnedBy(bystander)).toEqual({
      users: 1,
      userWallets: 1,
      walletSettings: 1,
      deploymentSettings: 1,
      apiKeys: 1,
      emailVerificationCodes: 1,
      paymentMethods: 1,
      stripeTransactions: 1,
      hardwareRequests: 1,
      feedbackSubmissions: 1,
      assistantConsents: 1,
      assistantConversations: 1,
      workloadAbuseDetections: 1,
      workloadProbeEvidence: 1,
      accountDeletionTokens: 0,
      templates: 2,
      templateFavorites: 0,
      organizations: 1,
      organizationMembers: 1,
      projects: 1
    });
    const [blockedDomain] = await db
      .select()
      .from(resolveTable("BlockedEmailDomains"))
      .where(eq(resolveTable("BlockedEmailDomains").domain, account.blockedDomain));
    expect(blockedDomain.triggeredByUserId).toBeNull();
  });

  it("recounts the feedback themes the account's feedback fed", async () => {
    const { service, db, account, bystander, token, answerActiveDeployments } = await setup();
    answerActiveDeployments([]);
    const theme = await seedFeedbackTheme({ itemCount: 3, distinctUserCount: 2 });
    await seedFeedbackSubmission({ userId: account.user.id, themeId: theme.id });
    await seedAssistantConversation({ userId: account.user.id, themeId: theme.id });
    await seedFeedbackSubmission({ userId: bystander.user.id, themeId: theme.id });

    await service.confirm({ token });

    const [recounted] = await db
      .select()
      .from(resolveTable("FeedbackThemes"))
      .where(eq(resolveTable("FeedbackThemes").id, theme.id));
    expect(recounted).toMatchObject({ itemCount: 1, distinctUserCount: 1 });
  });

  it("keeps the account's wallet row without an owner, so its derivation index and address stay on record", async () => {
    const { service, db, account, token, answerActiveDeployments } = await setup();
    answerActiveDeployments([]);

    await service.confirm({ token });

    const wallets = await db
      .select()
      .from(resolveTable("UserWallets"))
      .where(eq(resolveTable("UserWallets").id, account.wallet.id));
    expect(wallets).toEqual([expect.objectContaining({ id: account.wallet.id, address: account.address, userId: null, organizationId: null })]);
  });

  it("queues the cleanup of the identity and payment records the database cannot reach", async () => {
    const { service, account, token, answerActiveDeployments } = await setup();
    answerActiveDeployments([]);

    await service.confirm({ token });

    const jobs = await findJobRows(PurgeDeletedAccount[JOB_NAME], { data: { userId: account.user.id } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({
      userId: account.user.id,
      auth0UserId: account.user.userId,
      stripeCustomerId: account.user.stripeCustomerId,
      personalOrganizationId: account.organization.id,
      version: 1
    });
  });

  it("queues stopping the alerts of every team the account belonged to, keyed on a digest of its address", async () => {
    const { service, db, account, token, answerActiveDeployments, joinTeam } = await setup();
    answerActiveDeployments([]);
    const email = faker.internet.email();
    await db
      .update(resolveTable("Users"))
      .set({ email })
      .where(eq(resolveTable("Users").id, account.user.id));
    const teams = [await joinTeam("member"), await joinTeam("viewer")];

    await service.confirm({ token });

    const jobs = await findJobRows(StopTeamAlertsToDepartedMember[JOB_NAME], { data: { userId: account.user.id } });
    const addressSha256 = createHash("sha256").update(email.toLowerCase()).digest("hex");
    expect(jobs.map(({ data }) => data)).toEqual(
      expect.arrayContaining(teams.map(({ organization }) => ({ organizationId: organization.id, userId: account.user.id, addressSha256, version: 1 })))
    );
    expect(jobs).toHaveLength(teams.length);
  });

  it("keeps what the account wrote for a team organization without naming it, and erases what it wrote for itself", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam, findRows } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("billing");
    const accountRows = await team.seedRowsWrittenBy(account.user.id, { withWalletSetting: true });
    const ownerRows = await team.seedRowsWrittenBy(team.owner.id, { withWalletSetting: false });

    await service.confirm({ token });

    expect(await findRows(accountRows)).toEqual({
      stripeTransactions: [expect.objectContaining({ userId: null, organizationId: team.organization.id })],
      paymentMethods: [expect.objectContaining({ userId: null, organizationId: team.organization.id })],
      walletSettings: [expect.objectContaining({ userId: null, organizationId: team.organization.id })],
      deploymentSettings: [expect.objectContaining({ userId: null, organizationId: team.organization.id })]
    });
    expect(await findRows(ownerRows)).toEqual({
      stripeTransactions: [expect.objectContaining({ userId: team.owner.id })],
      paymentMethods: [expect.objectContaining({ userId: team.owner.id })],
      walletSettings: [],
      deploymentSettings: [expect.objectContaining({ userId: team.owner.id })]
    });
    expect(await team.memberCount()).toBe(1);
  });

  it("keeps the templates the account saved for a team, and the teammates' favorites of them, without naming their author", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam, templateRepository, seedTemplate, findTemplates } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("member");
    const teamTemplate = await seedTemplate({ userId: account.user.userId!, organizationId: team.organization.id, projectId: team.project.id, isPublic: true });
    const personalTemplate = await seedTemplate({ userId: account.user.userId!, organizationId: account.organization.id, projectId: null });
    const teammateTemplate = await seedTemplate({ userId: team.owner.userId!, organizationId: team.organization.id, projectId: team.project.id });
    await templateRepository.addFavorite(team.owner.userId!, teamTemplate.id);

    await service.confirm({ token });

    expect(await findTemplates([teamTemplate.id, personalTemplate.id, account.templateId, teammateTemplate.id])).toEqual([
      expect.objectContaining({ id: teamTemplate.id, userId: null, organizationId: team.organization.id, projectId: team.project.id, sdl: teamTemplate.sdl }),
      expect.objectContaining({ id: teammateTemplate.id, userId: team.owner.userId })
    ]);
    expect(await templateRepository.isFavorite(teamTemplate.id, team.owner.userId!)).toBe(true);
  });

  it("keeps only the removed page of the personal templates that were once public", async () => {
    const { service, db, account, token, answerActiveDeployments } = await setup();
    answerActiveDeployments([]);
    const personal = { organizationId: account.organization.id, userId: account.user.userId!, authorId: account.user.id };
    const removedAt = new Date("2026-11-10T10:00:00.000Z");
    const [published, removedByStaff, neverPublic] = await Promise.all([
      seedStoredTemplate({ ...personal, title: "Llama 3.1 Chat", visibility: "public", publishedAt: new Date() }),
      seedStoredTemplate({ ...personal, title: "Removed earlier", publishedAt: new Date(), moderationStatus: "removed", removedBy: "staff", removedAt }),
      seedStoredTemplate({ ...personal, title: "Private notes" })
    ]);
    await seedTemplateVersion({ templateId: published.id, createdById: account.user.id });

    await service.confirm({ token });

    const ids = [published.id, removedByStaff.id, neverPublic.id];
    const tombstones = resolveTable("TemplateTombstones");
    expect(
      await db
        .select()
        .from(resolveTable("Templates"))
        .where(inArray(resolveTable("Templates").id, ids))
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(resolveTable("TemplateVersions"))
        .where(eq(resolveTable("TemplateVersions").templateId, published.id))
    ).toEqual([]);
    expect(await db.select().from(tombstones).where(inArray(tombstones.templateId, ids)).orderBy(tombstones.title)).toEqual([
      { templateId: published.id, title: "Llama 3.1 Chat", removedAt: expect.any(Date) },
      { templateId: removedByStaff.id, title: "Removed earlier", removedAt }
    ]);
    expect(await container.resolve(TemplateRemovalRepository).findRemovedTitle(published.id)).toBe("Llama 3.1 Chat");
    expect(await container.resolve(TemplateRemovalRepository).findRemovedTitle(neverPublic.id)).toBeUndefined();
  });

  it("removes the templates of a team going with the account as their owner deleting them would", async () => {
    const { service, account, token, answerActiveDeployments, ownTeam } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam();
    const filed = { organizationId: team.organization.id, projectId: team.project.id, userId: account.user.userId!, authorId: account.user.id };
    const [published, neverPublic] = await Promise.all([
      seedStoredTemplate({ ...filed, title: "Team chat stack", visibility: "public", publishedAt: new Date(), description: "A description" }),
      seedStoredTemplate({ ...filed, title: "Team notes" })
    ]);

    await service.confirm({ token });

    expect(await findStoredTemplate(published.id)).toMatchObject({
      title: "Team chat stack",
      organizationId: team.organization.id,
      moderationStatus: "removed",
      removedBy: "owner",
      sdl: "",
      description: null,
      isPublic: false
    });
    expect(await findStoredTemplate(neverPublic.id)).toBeUndefined();
  });

  it("keeps the team's activity feed without the address the account was invited at or its name", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("member");
    const organizationId = team.organization.id;
    const invitation = await seedOrganizationInvitation({ organizationId, status: "accepted", acceptedByUserId: account.user.id });
    const activities = [
      await seedOrganizationActivity({
        organizationId,
        type: "member_invited",
        actorUserId: team.owner.id,
        payload: { email: invitation.email, role: "member" }
      }),
      await seedOrganizationActivity({
        organizationId,
        type: "member_granted",
        actorUserId: team.owner.id,
        payload: { userId: account.user.id, username: faker.internet.username(), role: "viewer" }
      })
    ];

    await service.confirm({ token });

    const activityRepository = container.resolve(OrganizationActivityRepository);
    expect(await Promise.all(activities.map(async ({ id }) => (await activityRepository.findById(id))?.payload))).toEqual([
      { role: "member" },
      { role: "viewer" }
    ]);
  });

  it("erases every row the account wrote for its personal organization rather than keeping it unnamed", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam, countRowsFiledUnder, seedPersonalRowsOf, findRows } = await setup();
    answerActiveDeployments([]);
    await joinTeam("member");
    const personalRows = await seedPersonalRowsOf(account.user.id, account.organization.id);

    await service.confirm({ token });

    expect(await countRowsFiledUnder(account.organization.id)).toEqual({ stripeTransactions: 0, paymentMethods: 0, walletSettings: 0, deploymentSettings: 0 });
    expect(await findRows(personalRows)).toEqual({ stripeTransactions: [], paymentMethods: [], walletSettings: [], deploymentSettings: [] });
  });

  it("lets an owner delete their account while another owner keeps the team", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam, countRowsOwnedBy } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("owner");

    await service.confirm({ token });

    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 0 });
    expect(await team.memberCount()).toBe(1);
  });

  it("refuses while the account created a Git deployment in a team that stays, keeping the account and the Git deployment", async () => {
    const { service, account, token, answerActiveDeployments, joinTeam, countRowsOwnedBy, countGitDeploymentsCreatedBy } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("member");
    await seedApp({ organizationId: team.organization.id, userId: account.user.id });
    const before = await countRowsOwnedBy(account);

    await expect(service.confirm({ token })).rejects.toMatchObject({
      status: 409,
      errorCode: "team_git_deployments",
      data: { gitDeploymentCount: 1 }
    });

    expect(await countRowsOwnedBy(account)).toEqual(before);
    expect(await countGitDeploymentsCreatedBy(account.user.id)).toBe(1);
    expect(await findJobRows(PurgeDeletedAccount[JOB_NAME], { data: { userId: account.user.id } })).toHaveLength(0);
  });

  it("deletes the Git deployments the account created for itself and for a team going with it", async () => {
    const { service, account, token, answerActiveDeployments, ownTeam, countRowsOwnedBy, countGitDeploymentsCreatedBy } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam();
    await seedApp({ organizationId: account.organization.id, userId: account.user.id });
    await seedApp({ organizationId: team.organization.id, userId: account.user.id });

    await service.confirm({ token });

    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 0 });
    expect(await countGitDeploymentsCreatedBy(account.user.id)).toBe(0);
  });

  it("leaves the team one owner when an owner deletes their account while the other owner steps down", async () => {
    const { service, token, answerActiveDeployments, joinTeam } = await setup();
    answerActiveDeployments([]);
    const team = await joinTeam("owner");
    const memberRepository = container.resolve(OrganizationMemberRepository);

    const outcomes = await Promise.allSettled([
      container.resolve(TxService).transaction(async () => {
        await container.resolve(OrganizationMemberService).assertAnotherOwnerRemains(team.organization.id, team.owner.id);
        await delay(200);
        await memberRepository.updateBy({ organizationId: team.organization.id, userId: team.owner.id }, { role: "admin" });
      }),
      service.confirm({ token })
    ]);

    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await memberRepository.count({ organizationId: team.organization.id, role: "owner" })).toBe(1);
  });

  it("deletes the teams the account is the only member of along with it, keeping what they paid and deployed", async () => {
    const { service, db, account, token, answerActiveDeployments, countRowsOwnedBy, ownTeam, findRows } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam();
    const accountRows = await team.seedRowsWrittenBy(account.user.id, { withWalletSetting: true });

    await service.confirm({ token });

    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 0 });
    const [organization] = await db
      .select()
      .from(resolveTable("Organizations"))
      .where(eq(resolveTable("Organizations").id, team.organization.id));
    expect(organization.deletedAt).toEqual(expect.any(Date));
    expect(await findRows(accountRows)).toEqual({
      stripeTransactions: [expect.objectContaining({ userId: null, organizationId: team.organization.id })],
      paymentMethods: [],
      walletSettings: [expect.objectContaining({ userId: null, autoReloadEnabled: false })],
      deploymentSettings: [expect.objectContaining({ userId: null, organizationId: team.organization.id })]
    });
    expect(await findJobRows(TeamOrganizationDeleted[JOB_NAME], { data: { organizationId: team.organization.id } })).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ organizationId: team.organization.id, deletedByUserId: account.user.id }) })
    ]);
  });

  it("refuses to forfeit the credits of a team going with the account beyond what was acknowledged, keeping both", async () => {
    const { service, db, account, token, answerActiveDeployments, countRowsOwnedBy, ownTeam } = await setup();
    answerActiveDeployments([]);
    await ownTeam({ balanceUakt: "12500000" });

    await expect(service.confirm({ token })).rejects.toMatchObject({
      status: 409,
      errorCode: "forfeit_acknowledgement_required",
      data: { balanceUsd: 12.5 }
    });

    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 1 });
    expect(
      await db
        .select()
        .from(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").createdByUserId, account.user.id))
    ).toEqual(expect.arrayContaining([expect.objectContaining({ type: "team", deletedAt: null })]));
  });

  it("waits for a deposit being recorded for a team going with the account, then refuses while the chain may still include it", async () => {
    const { service, account, token, answerActiveDeployments, countRowsOwnedBy, ownTeam } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam();
    const dseq = faker.string.numeric(8);
    const recording = holdTransaction(async () => {
      await container.resolve(DeploymentDepositRepository).createMany([
        {
          organizationId: team.organization.id,
          owner: team.wallet.address!,
          dseq,
          kind: "deployment_create",
          amount: "5000000",
          denom: "uact",
          amountCents: 500
        }
      ]);
    });
    await recording.held;

    const confirming = service.confirm({ token });
    await waitForLockWait('select %from "organizations"%for update');
    recording.release();
    await recording.committed;

    await expect(confirming).rejects.toMatchObject({ status: 409, errorCode: "active_deployments", data: { dseqs: [dseq] } });
    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 1 });
  });

  it("waits for someone joining a team the account owns alone, then refuses as its last owner", async () => {
    const { service, account, token, answerActiveDeployments, countRowsOwnedBy, ownTeam } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam();
    const joining = holdTransaction(async () => {
      await container.resolve(OrganizationMemberRepository).create({ organizationId: team.organization.id, userId: team.owner.id, role: "member" });
    });
    await joining.held;

    const confirming = service.confirm({ token });
    await waitForLockWait('select %from "organizations"%for update');
    joining.release();
    await joining.committed;

    await expect(confirming).rejects.toMatchObject({ status: 409, errorCode: "last_owner" });
    expect(await countRowsOwnedBy(account)).toMatchObject({ users: 1 });
  });

  it("refuses the last owner of a team organization other people are members of before erasing anything", async () => {
    const { service, account, token, answerActiveDeployments, countRowsOwnedBy, ownTeam, findRows } = await setup();
    answerActiveDeployments([]);
    const team = await ownTeam({ otherMemberRole: "member" });
    const accountRows = await team.seedRowsWrittenBy(account.user.id, { withWalletSetting: true });
    const before = await countRowsOwnedBy(account);

    await expect(service.confirm({ token })).rejects.toMatchObject({
      status: 409,
      errorCode: "last_owner",
      data: { organizations: [{ id: team.organization.id, name: team.organization.name }] }
    });

    expect(await countRowsOwnedBy(account)).toEqual(before);
    expect(await findRows(accountRows)).toEqual({
      stripeTransactions: [expect.objectContaining({ userId: account.user.id })],
      paymentMethods: [expect.objectContaining({ userId: account.user.id })],
      walletSettings: [expect.objectContaining({ userId: account.user.id })],
      deploymentSettings: [expect.objectContaining({ userId: account.user.id })]
    });
    expect(await findJobRows(PurgeDeletedAccount[JOB_NAME], { data: { userId: account.user.id } })).toHaveLength(0);
  });

  it("erases the deposit records of the personal organization and keeps the ones the account made in a team, without naming it", async () => {
    const { service, account, token, answerActiveDeployments } = await setup();
    const { organization: team } = await seedOrganizationWithOwner();
    await seedOrganizationMember({ organizationId: team.id, userId: account.user.id, role: "member" });
    const personalDeposit = await seedDeploymentDeposit({ organizationId: account.organization.id, actorUserId: account.user.id });
    const teamDeposit = await seedDeploymentDeposit({ organizationId: team.id, actorUserId: account.user.id });
    answerActiveDeployments([]);

    await service.confirm({ token });

    expect(await findDeploymentDeposit(personalDeposit.id)).toBeUndefined();
    expect(await findDeploymentDeposit(teamDeposit.id)).toMatchObject({ organizationId: team.id, actorUserId: null, amountCents: teamDeposit.amountCents });
  });

  describe("when the deleted account signs up again", () => {
    it("refuses a trial to the same identity if the deleted account was locked for workload abuse", async () => {
      const { service, account, token, answerActiveDeployments, answerBalanceOf, lockForWorkloadAbuse, registerAgain } = await setup();
      answerActiveDeployments([]);
      answerBalanceOf(account.address, undefined);
      await lockForWorkloadAbuse(account);

      await service.confirm({ token });
      const { wallet, grantTrial } = await registerAgain({ userId: account.user.userId!, email: faker.internet.email() });

      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({
        isTrialing: false,
        activatedAt: expect.any(Date),
        abuseLockedAt: expect.any(Date),
        abuseLockedReason: ABUSE_LOCK_REASON,
        deploymentAllowance: "0.00",
        feeAllowance: "0.00"
      });
    });

    it("refuses a trial to a new identity with the normalized email of a deleted account locked for workload abuse", async () => {
      const { service, account, token, answerActiveDeployments, answerBalanceOf, setEmailOf, lockForWorkloadAbuse, registerAgain } = await setup();
      answerActiveDeployments([]);
      answerBalanceOf(account.address, undefined);
      const localPart = faker.string.alphanumeric(12);
      const domain = `${faker.string.alphanumeric(12).toLowerCase()}.com`;
      await setEmailOf(account, ` ${localPart.toUpperCase()}@${domain.toUpperCase()} `);
      await lockForWorkloadAbuse(account);

      await service.confirm({ token });
      const { wallet, grantTrial } = await registerAgain({ userId: `auth0|${faker.string.alphanumeric(24)}`, email: `${localPart.toLowerCase()}@${domain}` });

      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({ isTrialing: false, abuseLockedReason: ABUSE_LOCK_REASON });
    });

    it("refuses a trial to a new identity with a plus-tagged variant of the email of a deleted account locked for workload abuse", async () => {
      const { service, account, token, answerActiveDeployments, answerBalanceOf, setEmailOf, lockForWorkloadAbuse, registerAgain } = await setup();
      answerActiveDeployments([]);
      answerBalanceOf(account.address, undefined);
      const localPart = faker.string.alpha({ length: 10, casing: "lower" });
      const domain = `${faker.string.alpha({ length: 12, casing: "lower" })}.com`;
      await setEmailOf(account, `${localPart}@${domain}`);
      await lockForWorkloadAbuse(account);

      await service.confirm({ token });
      const { wallet, grantTrial } = await registerAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: `${localPart.charAt(0).toUpperCase()}${localPart.slice(1)}+1@${domain.toUpperCase()}`
      });

      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({ isTrialing: false, abuseLockedReason: ABUSE_LOCK_REASON });
    });

    it("grants a trial again to the same identity and email if the deleted account was never locked", async () => {
      const { service, account, token, answerActiveDeployments, setEmailOf, registerAgain } = await setup();
      answerActiveDeployments([]);
      const email = await setEmailOf(account, faker.internet.email().toLowerCase());

      await service.confirm({ token });
      const { wallet, grantTrial } = await registerAgain({ userId: account.user.userId!, email });

      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, activatedAt: expect.any(Date), abuseLockedAt: null });
    });

    it("keeps no identity, email or user id of the deleted account in plain text", async () => {
      const { service, db, account, token, answerActiveDeployments, answerBalanceOf, setEmailOf, lockForWorkloadAbuse } = await setup();
      answerActiveDeployments([]);
      answerBalanceOf(account.address, undefined);
      const email = await setEmailOf(account, faker.internet.email());
      await lockForWorkloadAbuse(account);
      const rememberedBefore = await db.select({ id: resolveTable("DeletedAccountAbuseLocks").id }).from(resolveTable("DeletedAccountAbuseLocks"));

      await service.confirm({ token });

      const remembered = (await db.select().from(resolveTable("DeletedAccountAbuseLocks"))).filter(
        row => !rememberedBefore.some(before => before.id === row.id)
      );
      expect(remembered).toEqual([
        {
          id: expect.any(String),
          identityHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          emailHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          reason: ABUSE_LOCK_REASON,
          createdAt: expect.any(Date)
        }
      ]);
      const stored = JSON.stringify(remembered).toLowerCase();
      expect(stored).not.toContain(account.user.userId!.toLowerCase());
      expect(stored).not.toContain(email.toLowerCase());
      expect(stored).not.toContain(account.user.id);
    });

    it("refuses a new trial to a returning account inside the configured limits and queues its review with the deleted account", async () => {
      const { service, account, token, answerActiveDeployments, setEmailOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4 });
      const localPart = faker.string.alpha({ length: 10, casing: "lower" });
      const domain = `${faker.string.alpha({ length: 12, casing: "lower" })}.com`;
      await setEmailOf(account, `${localPart}@${domain}`);
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { user, wallet, grantTrial, refusal } = await signUpAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: `${localPart}+again@${domain.toUpperCase()}`
      });

      expect(refusal).toBeUndefined();
      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({
        isTrialing: false,
        activatedAt: expect.any(Date),
        abuseLockedAt: expect.any(Date),
        abuseLockedReason: DELETED_TRIAL_ACCOUNT_LOCK_REASON,
        deploymentAllowance: "0.00",
        feeAllowance: "0.00"
      });
      expect(await findJobRows(ReviewRefusedTrial[JOB_NAME], { data: { userId: user.id } })).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            userId: user.id,
            deletedAccount: { walletAddress: account.address, deletedAt: expect.any(String), deletionsOnRecord: 1 }
          })
        })
      ]);
    });

    it("refuses a new trial to a sign-up from the browser of a deleted trial account under another identity and email", async () => {
      const { service, account, token, answerActiveDeployments, setFingerprintOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4 });
      const fingerprint = await setFingerprintOf(account, faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }));
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { user, wallet, grantTrial, refusal } = await signUpAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: faker.internet.email().toLowerCase(),
        lastFingerprint: fingerprint
      });

      expect(refusal).toBeUndefined();
      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({ isTrialing: false, abuseLockedAt: expect.any(Date), abuseLockedReason: DELETED_TRIAL_ACCOUNT_LOCK_REASON });
      expect(await findJobRows(ReviewRefusedTrial[JOB_NAME], { data: { userId: user.id } })).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({ deletedAccount: { walletAddress: account.address, deletedAt: expect.any(String), deletionsOnRecord: 1 } })
        })
      ]);
    });

    it("refuses a new trial to a sign-up with the browser id of a deleted trial account after its network changed, once enforced", async () => {
      const { service, account, token, answerActiveDeployments, setBrowserIdOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4, browserMatchMode: "enforce" });
      const browserId = await setBrowserIdOf(account, faker.string.uuid());
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { user, wallet, grantTrial } = await signUpAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: faker.internet.email().toLowerCase(),
        lastBrowserId: browserId
      });

      expect(grantTrial).not.toHaveBeenCalled();
      expect(wallet).toMatchObject({ isTrialing: false, abuseLockedAt: expect.any(Date), abuseLockedReason: DELETED_TRIAL_ACCOUNT_LOCK_REASON });
      expect(await findJobRows(ReviewRefusedTrial[JOB_NAME], { data: { userId: user.id } })).toHaveLength(1);
    });

    it("grants that sign-up its trial while browser id matching only reports", async () => {
      const { service, account, token, answerActiveDeployments, setBrowserIdOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4, browserMatchMode: "report" });
      const browserId = await setBrowserIdOf(account, faker.string.uuid());
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { wallet, grantTrial } = await signUpAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: faker.internet.email().toLowerCase(),
        lastBrowserId: browserId
      });

      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, abuseLockedAt: null });
    });

    it("grants a trial to the same email and browser after the e2e suite deleted its trial account on the e2e inbox domain", async () => {
      const { service, db, account, token, answerActiveDeployments, setEmailOf, setFingerprintOf, startTrialOf, limitReturningTrials, signUpAgain } =
        await setup();
      answerActiveDeployments([]);
      const e2eEmailDomain = `e2e.${faker.string.alpha({ length: 12, casing: "lower" })}.test`;
      limitReturningTrials({ cooldownHours: 4, e2eEmailDomain });
      const email = await setEmailOf(account, `e2e-${faker.string.alphanumeric(8).toLowerCase()}@${e2eEmailDomain}`);
      await db
        .update(resolveTable("Users"))
        .set({ emailVerified: true })
        .where(eq(resolveTable("Users").id, account.user.id));
      const fingerprint = await setFingerprintOf(account, faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }));
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { wallet, grantTrial } = await signUpAgain({ userId: `auth0|${faker.string.alphanumeric(24)}`, email, lastFingerprint: fingerprint });

      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, activatedAt: expect.any(Date), abuseLockedAt: null });
    });

    it("grants a trial to a sign-up from the browser of a deleted trial account while fingerprint matching is switched off", async () => {
      const { service, account, token, answerActiveDeployments, setFingerprintOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4, matchesFingerprint: false });
      const fingerprint = await setFingerprintOf(account, faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }));
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      const { wallet, grantTrial, refusal } = await signUpAgain({
        userId: `auth0|${faker.string.alphanumeric(24)}`,
        email: faker.internet.email().toLowerCase(),
        lastFingerprint: fingerprint
      });

      expect(refusal).toBeUndefined();
      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, abuseLockedAt: null });
    });

    it("grants a trial again to a returning account outside the configured limits", async () => {
      const { service, db, account, token, answerActiveDeployments, setEmailOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4, maxReturns: 1 });
      const email = await setEmailOf(account, faker.internet.email().toLowerCase());
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });
      await db
        .update(resolveTable("DeletedTrialAccounts"))
        .set({ createdAt: subHours(new Date(), 5) })
        .where(eq(resolveTable("DeletedTrialAccounts").walletAddress, account.address));
      const { user, wallet, grantTrial, refusal } = await signUpAgain({ userId: account.user.userId!, email });

      expect(refusal).toBeUndefined();
      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, activatedAt: expect.any(Date) });
      expect(await findJobRows(ReviewRefusedTrial[JOB_NAME], { data: { userId: user.id } })).toEqual([]);
    });

    it.each([
      { isTrialing: true, activatedAt: null },
      { isTrialing: false, activatedAt: new Date() }
    ])("grants a trial to a returning account whose deleted account left no trial on record, case %#", async trial => {
      const { service, account, token, answerActiveDeployments, answerBalanceOf, setEmailOf, startTrialOf, limitReturningTrials, signUpAgain } = await setup();
      answerActiveDeployments([]);
      answerBalanceOf(account.address, undefined);
      limitReturningTrials({ cooldownHours: 4, maxReturns: 0 });
      const email = await setEmailOf(account, faker.internet.email().toLowerCase());
      await startTrialOf(account, trial);

      await service.confirm({ token });
      const { wallet, grantTrial, refusal } = await signUpAgain({ userId: account.user.userId!, email });

      expect(refusal).toBeUndefined();
      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(wallet).toMatchObject({ isTrialing: true, activatedAt: expect.any(Date) });
    });

    it("keeps no identity, email, fingerprint, browser id or user id of a deleted trial account in plain text", async () => {
      const { service, db, account, token, answerActiveDeployments, setEmailOf, setFingerprintOf, setBrowserIdOf, startTrialOf, limitReturningTrials } =
        await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4 });
      const email = await setEmailOf(account, faker.internet.email());
      const fingerprint = await setFingerprintOf(account, faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }));
      const browserId = await setBrowserIdOf(account, faker.string.uuid());
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });

      await service.confirm({ token });

      const remembered = await db
        .select()
        .from(resolveTable("DeletedTrialAccounts"))
        .where(eq(resolveTable("DeletedTrialAccounts").walletAddress, account.address));
      expect(remembered).toEqual([
        {
          id: expect.any(String),
          identityHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          emailHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          fingerprintHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          browserIdHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          walletAddress: account.address,
          refusedUserId: null,
          createdAt: expect.any(Date)
        }
      ]);
      const stored = JSON.stringify(remembered).toLowerCase();
      expect(stored).not.toContain(account.user.userId!.toLowerCase());
      expect(stored).not.toContain(email.toLowerCase());
      expect(stored).not.toContain(fingerprint);
      expect(stored).not.toContain(browserId);
      expect(stored).not.toContain(account.user.id);
    });

    it("keeps no user id of a refused account once that account is deleted too", async () => {
      const {
        service,
        db,
        account,
        token,
        issueDeletionTokenFor,
        answerActiveDeployments,
        answerBalanceOf,
        setEmailOf,
        startTrialOf,
        limitReturningTrials,
        signUpAgain
      } = await setup();
      answerActiveDeployments([]);
      limitReturningTrials({ cooldownHours: 4 });
      const email = await setEmailOf(account, faker.internet.email().toLowerCase());
      await startTrialOf(account, { isTrialing: true, activatedAt: new Date() });
      await service.confirm({ token });
      const { user: refusedUser, wallet: refusedWallet } = await signUpAgain({ userId: account.user.userId!, email });
      answerBalanceOf(refusedWallet.address!, undefined);
      const findRemembered = async () =>
        await db
          .select({ refusedUserId: resolveTable("DeletedTrialAccounts").refusedUserId })
          .from(resolveTable("DeletedTrialAccounts"))
          .where(eq(resolveTable("DeletedTrialAccounts").walletAddress, account.address));
      const whileRefused = await findRemembered();

      await service.confirm({ token: await issueDeletionTokenFor(refusedUser.id) });

      expect(whileRefused).toEqual([{ refusedUserId: refusedUser.id }]);
      expect(await findRemembered()).toEqual([{ refusedUserId: null }]);
    });
  });

  it("leaves the account untouched while it still has an active deployment", async () => {
    const { service, account, token, answerActiveDeployments, countRowsOwnedBy } = await setup();
    answerActiveDeployments([account.address]);

    await expect(service.confirm({ token })).rejects.toMatchObject({ status: 409 });

    expect(await countRowsOwnedBy(account)).toEqual(expect.objectContaining({ users: 1, userWallets: 1, templates: 1, accountDeletionTokens: 1 }));
    expect(await findJobRows(PurgeDeletedAccount[JOB_NAME], { data: { userId: account.user.id } })).toHaveLength(0);
  });

  async function setup() {
    await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const templateRepository = container.resolve(UserTemplateRepository);
    const personalOrganizationService = container.resolve(PersonalOrganizationService);
    const restApiNodeUrl = container.resolve(CoreConfigService).get("REST_API_NODE_URL");
    vi.spyOn(container.resolve(DenomExchangeService), "getExchangeRateToUSD").mockResolvedValue({
      price: 1,
      volume: 0,
      marketCap: 0,
      marketCapRank: 0,
      priceChange24h: 0,
      priceChangePercentage24: 0
    });

    const account = await seedAccount();
    const bystander = await seedAccount();

    const sharedTemplateId = await inOrganization(bystander.organization.id, () => templateRepository.createTemplate(bystander.user.userId!, templateInput()));
    await templateRepository.addFavorite(account.user.userId!, sharedTemplateId);
    await templateRepository.addFavorite(bystander.user.userId!, account.templateId);

    const token = await issueDeletionTokenFor(account.user.id);

    async function inOrganization<R>(organizationId: string, run: () => Promise<R>) {
      const executionContextService = container.resolve(ExecutionContextService);

      return await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId, organizationType: "personal" }));
        return await run();
      });
    }

    async function issueDeletionTokenFor(userId: string) {
      const issued = faker.string.alphanumeric(43);
      await container.resolve(AccountDeletionTokenRepository).replaceForUser({
        userId,
        tokenHash: createHash("sha256").update(issued).digest("hex"),
        acknowledgedForfeitUsd: 0,
        expiresAt: addMinutes(new Date(), 10)
      });

      return issued;
    }

    async function seedAccount() {
      const { user, wallet, address } = await seedUserWithWallet({
        isTrialing: true,
        user: { userId: `auth0|${faker.string.alphanumeric(24)}`, stripeCustomerId: `cus_${faker.string.alphanumeric(14)}` }
      });
      const blockedDomain = faker.internet.domainName().toLowerCase();
      const dseq = faker.string.numeric(8);
      const organization = await personalOrganizationService.ensureForUser(user);
      const organizationId = organization.id;

      await seedWalletSetting({ userId: user.id, walletId: wallet.id });
      await seedDeploymentSetting({ userId: user.id });
      await db
        .insert(resolveTable("ApiKeys"))
        .values({ userId: user.id, organizationId, hashedKey: faker.string.alphanumeric(64), keyFormat: "ac.sk", name: "ci" });
      await db
        .insert(resolveTable("EmailVerificationCodes"))
        .values({ userId: user.id, email: user.email ?? faker.internet.email(), code: "0".repeat(64), expiresAt: new Date() });
      await db
        .insert(resolveTable("PaymentMethods"))
        .values({ userId: user.id, organizationId, fingerprint: faker.string.alphanumeric(16), paymentMethodId: `pm_${faker.string.alphanumeric(14)}` });
      await db.insert(resolveTable("StripeTransactions")).values({ userId: user.id, organizationId, type: "payment_intent", amount: 1000 });
      await db.insert(resolveTable("HardwareRequests")).values({ userId: user.id, category: "other", contactEmail: faker.internet.email() });
      await seedFeedbackSubmission({ userId: user.id });
      await seedAssistantConsent({ userId: user.id });
      await seedAssistantConversation({ userId: user.id });
      await db.insert(resolveTable("WorkloadAbuseDetections")).values({
        userId: user.id,
        walletId: wallet.id,
        dseq,
        provider: "akash1provider",
        verdict: "soft",
        probeStatus: "ok",
        signals: [],
        evidenceExcerpt: "xmrig"
      });
      await db
        .insert(resolveTable("WorkloadProbeEvidence"))
        .values({ walletId: wallet.id, dseq, provider: "akash1provider", service: "web", shellStatus: "ok", verdict: "clean" });
      await db.insert(resolveTable("BlockedEmailDomains")).values({ domain: blockedDomain, triggeredByUserId: user.id });
      const templateId = await inOrganization(organizationId, () => templateRepository.createTemplate(user.userId!, templateInput()));
      await personalOrganizationService.adoptUserRows(user, organization);

      return { user, wallet, address, blockedDomain, templateId, organization };
    }

    function templateInput() {
      return { title: faker.lorem.words(2), sdl: 'version: "2.0"', cpu: 1000, ram: 1024, storage: 1024 };
    }

    function answerActiveDeployments(owners: string[]) {
      const deployments = owners.map(owner => createDeploymentInfoSeed({ owner, state: "active" }));
      nock(restApiNodeUrl)
        .persist()
        .get(DEPLOYMENT_LIST_PATH)
        .query(true)
        .reply(200, { deployments, pagination: { next_key: null, total: String(deployments.length) } });
    }

    async function countRowsOwnedBy({ user, wallet, organization }: Awaited<ReturnType<typeof seedAccount>>) {
      const count = async (table: PgTable, where: SQL) => {
        const [row] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(table)
          .where(where);
        return row.count;
      };

      return {
        users: await count(resolveTable("Users"), eq(resolveTable("Users").id, user.id)),
        userWallets: await count(resolveTable("UserWallets"), eq(resolveTable("UserWallets").userId, user.id)),
        walletSettings: await count(resolveTable("WalletSetting"), eq(resolveTable("WalletSetting").userId, user.id)),
        deploymentSettings: await count(resolveTable("DeploymentSettings"), eq(resolveTable("DeploymentSettings").userId, user.id)),
        apiKeys: await count(resolveTable("ApiKeys"), eq(resolveTable("ApiKeys").userId, user.id)),
        emailVerificationCodes: await count(resolveTable("EmailVerificationCodes"), eq(resolveTable("EmailVerificationCodes").userId, user.id)),
        paymentMethods: await count(resolveTable("PaymentMethods"), eq(resolveTable("PaymentMethods").userId, user.id)),
        stripeTransactions: await count(resolveTable("StripeTransactions"), eq(resolveTable("StripeTransactions").userId, user.id)),
        hardwareRequests: await count(resolveTable("HardwareRequests"), eq(resolveTable("HardwareRequests").userId, user.id)),
        feedbackSubmissions: await count(resolveTable("FeedbackSubmissions"), eq(resolveTable("FeedbackSubmissions").userId, user.id)),
        assistantConsents: await count(resolveTable("AssistantConsents"), eq(resolveTable("AssistantConsents").userId, user.id)),
        assistantConversations: await count(resolveTable("AssistantConversations"), eq(resolveTable("AssistantConversations").userId, user.id)),
        workloadAbuseDetections: await count(resolveTable("WorkloadAbuseDetections"), eq(resolveTable("WorkloadAbuseDetections").userId, user.id)),
        workloadProbeEvidence: await count(resolveTable("WorkloadProbeEvidence"), eq(resolveTable("WorkloadProbeEvidence").walletId, wallet.id)),
        accountDeletionTokens: await count(resolveTable("AccountDeletionTokens"), eq(resolveTable("AccountDeletionTokens").userId, user.id)),
        templates: await count(resolveTable("Templates"), eq(resolveTable("Templates").userId, user.userId!)),
        templateFavorites: await count(resolveTable("TemplateFavorites"), eq(resolveTable("TemplateFavorites").userId, user.userId!)),
        organizations: await count(resolveTable("Organizations"), eq(resolveTable("Organizations").id, organization.id)),
        organizationMembers: await count(resolveTable("OrganizationMembers"), eq(resolveTable("OrganizationMembers").organizationId, organization.id)),
        projects: await count(resolveTable("Projects"), eq(resolveTable("Projects").organizationId, organization.id))
      };
    }

    async function joinTeam(role: OrganizationRole) {
      const team = await seedTeam();
      await seedOrganizationMember({ organizationId: team.organization.id, userId: account.user.id, role });

      return team;
    }

    async function ownTeam(input: { otherMemberRole?: OrganizationRole; balanceUakt?: string } = {}) {
      const {
        user: owner,
        organization,
        project
      } = await seedOrganizationWithOwner({ user: { userId: faker.string.uuid() }, createdByUserId: account.user.id });
      await db.delete(resolveTable("OrganizationMembers")).where(eq(resolveTable("OrganizationMembers").userId, owner.id));
      await seedOrganizationMember({ organizationId: organization.id, userId: account.user.id, role: "owner" });
      if (input.otherMemberRole) await seedOrganizationMember({ organizationId: organization.id, userId: owner.id, role: input.otherMemberRole });

      const team = await teamRowsSeeder({ owner, organization, project });
      answerBalanceOf(team.wallet.address!, input.balanceUakt);

      return team;
    }

    function answerBalanceOf(address: string, balanceUakt: string | undefined) {
      nock(restApiNodeUrl)
        .persist()
        .get(uri => uri.includes("/cosmos/authz/v1beta1/grants") && uri.includes(address))
        .reply(
          200,
          balanceUakt
            ? createDeploymentGrantResponseSeed({ grantee: address, amount: balanceUakt, grantType: "/akash.escrow.v1.DepositAuthorization" })
            : { grants: [], pagination: { next_key: null, total: "0" } }
        );
    }

    async function setEmailOf({ user }: Awaited<ReturnType<typeof seedAccount>>, email: string) {
      await db
        .update(resolveTable("Users"))
        .set({ email })
        .where(eq(resolveTable("Users").id, user.id));

      return email;
    }

    async function setFingerprintOf({ user }: Awaited<ReturnType<typeof seedAccount>>, fingerprint: string) {
      await db
        .update(resolveTable("Users"))
        .set({ lastFingerprint: fingerprint })
        .where(eq(resolveTable("Users").id, user.id));

      return fingerprint;
    }

    async function lockForWorkloadAbuse({ wallet }: Awaited<ReturnType<typeof seedAccount>>) {
      await db
        .update(resolveTable("UserWallets"))
        .set({ isTrialing: false, deploymentAllowance: "0", feeAllowance: "0", abuseLockedAt: new Date(), abuseLockedReason: ABUSE_LOCK_REASON })
        .where(eq(resolveTable("UserWallets").id, wallet.id));
    }

    async function startTrialOf({ wallet }: Awaited<ReturnType<typeof seedAccount>>, trial: { isTrialing: boolean; activatedAt: Date | null }) {
      await db
        .update(resolveTable("UserWallets"))
        .set(trial)
        .where(eq(resolveTable("UserWallets").id, wallet.id));
    }

    async function setBrowserIdOf({ user }: Awaited<ReturnType<typeof seedAccount>>, browserId: string) {
      await db
        .update(resolveTable("Users"))
        .set({ lastBrowserId: browserId })
        .where(eq(resolveTable("Users").id, user.id));

      return browserId;
    }

    function limitReturningTrials(limits: {
      cooldownHours: number;
      maxReturns?: number;
      matchesFingerprint?: boolean;
      e2eEmailDomain?: string;
      browserMatchMode?: "off" | "report" | "enforce";
    }) {
      const workloadAbuseConfig = container.resolve(WorkloadAbuseConfigService);
      const readWorkloadAbuseConfig = workloadAbuseConfig.get.bind(workloadAbuseConfig);
      const overrides: Partial<Record<Parameters<typeof readWorkloadAbuseConfig>[0], unknown>> = {
        WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: 9,
        WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: limits.cooldownHours,
        WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: limits.maxReturns ?? 5,
        WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: limits.matchesFingerprint ?? true,
        WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: limits.e2eEmailDomain,
        WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: limits.browserMatchMode ?? "report"
      };
      vi.spyOn(workloadAbuseConfig, "get").mockImplementation((key =>
        key in overrides ? overrides[key] : readWorkloadAbuseConfig(key)) as typeof workloadAbuseConfig.get);
    }

    async function signUpAgain(identity: { userId: string; email: string; lastFingerprint?: string; lastBrowserId?: string }) {
      const lastFingerprint = identity.lastFingerprint ?? faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" });
      const user = await seedUser({ ...identity, lastFingerprint, emailVerified: true });
      await personalOrganizationService.ensureForUser(user);
      const grantTrial = vi
        .spyOn(container.resolve(ManagedUserWalletService), "createAndAuthorizeTrialSpending")
        .mockImplementation(async (_signer, { addressIndex }) => ({ address: `granted-${addressIndex}`, limits: { deployment: 7_000_000, fees: 3_000_000 } }));
      vi.spyOn(container.resolve(DomainEventsService), "publish").mockResolvedValue(null);

      const refusal: unknown = await container
        .resolve(WalletInitializerService)
        .initializeAndGrantTrialLimits(user.id)
        .then(
          () => undefined,
          (error: unknown) => error
        );

      const [wallet] = await db
        .select()
        .from(resolveTable("UserWallets"))
        .where(eq(resolveTable("UserWallets").userId, user.id));
      return { user, wallet, grantTrial, refusal };
    }

    async function registerAgain(identity: { userId: string; email: string }) {
      const { refusal, ...registered } = await signUpAgain(identity);
      if (refusal) throw refusal;

      return registered;
    }

    async function seedTeam() {
      const { user: owner, organization, project } = await seedOrganizationWithOwner({ user: { userId: faker.string.uuid() } });

      return await teamRowsSeeder({ owner, organization, project });
    }

    async function teamRowsSeeder(team: { owner: SeededTeam["user"]; organization: SeededTeam["organization"]; project: SeededTeam["project"] }) {
      const [wallet] = await db
        .insert(resolveTable("UserWallets"))
        .values({ userId: null, organizationId: team.organization.id, address: createAkashAddress(), isTrialing: false })
        .returning();
      const organizationId = team.organization.id;

      async function seedRowsWrittenBy(userId: string, { withWalletSetting }: { withWalletSetting: boolean }) {
        const [transaction] = await db
          .insert(resolveTable("StripeTransactions"))
          .values({ userId, organizationId, type: "payment_intent", amount: 2500 })
          .returning();
        const [paymentMethod] = await db
          .insert(resolveTable("PaymentMethods"))
          .values({ userId, organizationId, fingerprint: faker.string.alphanumeric(16), paymentMethodId: `pm_${faker.string.alphanumeric(14)}` })
          .returning();
        const walletSetting = withWalletSetting ? await seedWalletSetting({ userId, walletId: wallet.id, organizationId }) : undefined;
        const deploymentSetting = await seedDeploymentSetting({ userId, organizationId, projectId: team.project.id });

        return {
          stripeTransactionIds: [transaction.id],
          paymentMethodIds: [paymentMethod.id],
          walletSettingIds: walletSetting ? [walletSetting.id] : [],
          deploymentSettingIds: [deploymentSetting.id]
        };
      }

      async function memberCount() {
        return await count(resolveTable("OrganizationMembers"), eq(resolveTable("OrganizationMembers").organizationId, organizationId));
      }

      return { ...team, wallet, seedRowsWrittenBy, memberCount };
    }

    async function findRows(ids: Awaited<ReturnType<Awaited<ReturnType<typeof seedTeam>>["seedRowsWrittenBy"]>>) {
      return {
        stripeTransactions: await rowsOf(resolveTable("StripeTransactions"), ids.stripeTransactionIds),
        paymentMethods: await rowsOf(resolveTable("PaymentMethods"), ids.paymentMethodIds),
        walletSettings: await rowsOf(resolveTable("WalletSetting"), ids.walletSettingIds),
        deploymentSettings: await rowsOf(resolveTable("DeploymentSettings"), ids.deploymentSettingIds)
      };
    }

    async function seedPersonalRowsOf(userId: string, organizationId: string) {
      const [transaction] = await db
        .insert(resolveTable("StripeTransactions"))
        .values({ userId, organizationId, type: "payment_intent", amount: 2500 })
        .returning();
      const [paymentMethod] = await db
        .insert(resolveTable("PaymentMethods"))
        .values({ userId, organizationId, fingerprint: faker.string.alphanumeric(16), paymentMethodId: `pm_${faker.string.alphanumeric(14)}` })
        .returning();
      const deploymentSetting = await seedDeploymentSetting({ userId, organizationId });

      return {
        stripeTransactionIds: [transaction.id],
        paymentMethodIds: [paymentMethod.id],
        walletSettingIds: [],
        deploymentSettingIds: [deploymentSetting.id]
      };
    }

    async function seedTemplate(input: { userId: string; organizationId: string; projectId: string | null; isPublic?: boolean }) {
      const [template] = await db
        .insert(resolveTable("Templates"))
        .values({ ...input, ...templateInput() })
        .returning();

      return template;
    }

    async function findTemplates(ids: string[]) {
      const rows = await rowsOf(resolveTable("Templates"), ids);

      return ids.flatMap(id => rows.filter(row => row.id === id));
    }

    async function rowsOf(table: PgTable & { id: PgColumn }, ids: string[]) {
      return ids.length ? await db.select().from(table).where(inArray(table.id, ids)) : [];
    }

    async function countRowsFiledUnder(organizationId: string) {
      return {
        stripeTransactions: await count(resolveTable("StripeTransactions"), eq(resolveTable("StripeTransactions").organizationId, organizationId)),
        paymentMethods: await count(resolveTable("PaymentMethods"), eq(resolveTable("PaymentMethods").organizationId, organizationId)),
        walletSettings: await count(resolveTable("WalletSetting"), eq(resolveTable("WalletSetting").organizationId, organizationId)),
        deploymentSettings: await count(resolveTable("DeploymentSettings"), eq(resolveTable("DeploymentSettings").organizationId, organizationId))
      };
    }

    async function count(table: PgTable, where: SQL) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(table)
        .where(where);
      return row.count;
    }

    return {
      service: container.resolve(AccountDeletionService),
      db,
      account,
      bystander,
      token,
      issueDeletionTokenFor,
      answerActiveDeployments,
      answerBalanceOf,
      setEmailOf,
      setFingerprintOf,
      setBrowserIdOf,
      lockForWorkloadAbuse,
      startTrialOf,
      limitReturningTrials,
      signUpAgain,
      registerAgain,
      countRowsOwnedBy,
      countGitDeploymentsCreatedBy: async (userId: string) => await count(resolveTable("Apps"), eq(resolveTable("Apps").userId, userId)),
      joinTeam,
      ownTeam,
      findRows,
      countRowsFiledUnder,
      seedPersonalRowsOf,
      templateRepository,
      seedTemplate,
      findTemplates
    };
  }
});
