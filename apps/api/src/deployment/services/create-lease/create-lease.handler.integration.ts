import "@src/app/providers/jobs.provider";

import { BidHttpService, type DeploymentInfo, LeaseHttpService } from "@akashnetwork/http-sdk";
import { eq } from "drizzle-orm";
import createError from "http-errors";
import * as fs from "node:fs";
import * as path from "node:path";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ActivityRepository } from "@src/activity/repositories/activity/activity.repository";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { type ApiPgDatabase, type EnqueueOptions, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { DeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import { AutoLeaseHandler } from "@src/deployment/services/auto-lease/auto-lease.handler";
import { AutoLease, autoLeaseKeyFor } from "@src/deployment/services/auto-lease/auto-lease.job";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE } from "@src/deployment/services/lease/lease.service";
import { ACCESS_REVOKED_ERROR_CODE } from "@src/deployment/services/member-deployment-access/member-deployment-access.service";
import { ReconcileLeaseCreateHandler } from "@src/deployment/services/reconcile-lease-create/reconcile-lease-create.handler";
import {
  ReconcileLeaseCreate,
  reconcileLeaseCreateKeyFor,
  reconcileLeaseCreateOptionsFor
} from "@src/deployment/services/reconcile-lease-create/reconcile-lease-create.job";
import { pendingLeaseActivityOf } from "@src/deployment/utils/lease-activity/lease-activity";
import {
  PROVIDER_MANIFEST_VERSION_STALE_ERROR_CODE,
  PROVIDER_MANIFEST_VERSION_STALE_MESSAGE,
  ProviderService
} from "@src/provider/services/provider/provider.service";
import { CreateLeaseHandler } from "./create-lease.handler";
import { CREATE_LEASE_RETRY_OPTIONS, CreateLease, createLeaseKeyFor, leaseWalletRefOf, type OneClickPick } from "./create-lease.job";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createBid } from "@test/seeders/bid.seeder";
import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedOrganizationMember, seedOrganizationWithOwner, seedProject, seedProjectMember } from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet, seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const HELLO_WORLD_SDL = fs.readFileSync(path.resolve(__dirname, "../../../../test/mocks/hello-world-sdl.yml"), "utf8");

const ACCESS_REVOKED = { code: ACCESS_REVOKED_ERROR_CODE, message: "You no longer have access to this deployment." };

type Revocation = "membership" | "projectGrant" | "team";

const jobWorkers = useJobWorkers(() => [
  container.resolve(CreateLeaseHandler),
  container.resolve(AutoLeaseHandler),
  container.resolve(ReconcileLeaseCreateHandler)
]);

describe(CreateLeaseHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates the leases and sends the manifest derived from the stored definition, run the way a worker runs it", async () => {
    const { createInBackground, findActivity, awaitCompleted, signerService, providerService, wallet, actorId } = await setup();

    await createInBackground();

    await awaitCompleted();
    expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(expect.objectContaining({ id: wallet.id }), expect.any(Array), {
      actingUserId: actorId
    });
    expect(providerService.sendManifest).toHaveBeenCalledWith(
      expect.objectContaining({ dseq: expect.any(String), manifest: expect.stringContaining('"name":"web"') })
    );
    expect(providerService.toProviderAuth).toHaveBeenCalledWith({ walletId: wallet.id, provider: expect.any(String) });
    expect(await findActivity()).toMatchObject({ status: "succeeded" });
  });

  it("reports a one-click deploy's lease created once, for the member who deployed, run the way a worker runs it", async () => {
    const { createInBackground, awaitCompleted, analyticsService, actorId, leases } = await setup({ oneClickPick: "console" });

    await createInBackground();

    await awaitCompleted();
    const leaseReports = analyticsService.track.mock.calls.filter(([, eventName]) => eventName === "onboarding_lease_created");
    expect(leaseReports).toEqual([
      [actorId, "onboarding_lease_created", { category: "onboarding", dseq: leases[0].dseq, providers: [leases[0].provider], pickedBy: "console" }]
    ]);
  });

  it("reports a lease the member picked the provider for as created once, run the way a worker runs it", async () => {
    const { createInBackground, awaitCompleted, analyticsService, actorId, leases, activityId } = await setup();

    await createInBackground();

    await awaitCompleted();
    const leaseReports = analyticsService.track.mock.calls.filter(([, eventName]) => eventName === "lease_created");
    expect(leaseReports).toEqual([
      [
        actorId,
        "lease_created",
        { category: "deployments", dseq: leases[0].dseq, providers: [leases[0].provider] },
        { insertId: `lease_created:${activityId}` }
      ]
    ]);
  });

  it("reports a manifest the provider refused as a lease that failed at the manifest stage", async () => {
    const { createInBackground, awaitCompleted, analyticsService, providerService, actorId, leases } = await setup();
    providerService.sendManifest.mockRejectedValue(
      createError(422, "refused", { errorCode: "provider_manifest_invalid", data: { reason: "invalid manifest" } })
    );

    await createInBackground();

    await awaitCompleted();
    const failureReports = analyticsService.track.mock.calls.filter(([, eventName]) => eventName === "lease_create_failed");
    expect(failureReports).toEqual([
      [
        actorId,
        "lease_create_failed",
        { category: "deployments", dseq: leases[0].dseq, providers: [leases[0].provider], errorCode: "provider_manifest_invalid", failureStage: "manifest" },
        { insertId: expect.stringMatching(/^lease_create_failed:/) }
      ]
    ]);
  });

  it("reports a provider still behind the chain as a manifest it did not receive, failed at the provider stage", async () => {
    const { createInBackground, waitForJobIn, analyticsService, providerService, actorId, leases } = await setup();
    providerService.sendManifest.mockRejectedValue(
      createError(409, PROVIDER_MANIFEST_VERSION_STALE_MESSAGE, { errorCode: PROVIDER_MANIFEST_VERSION_STALE_ERROR_CODE })
    );

    await createInBackground({ retryLimit: 0 });

    await waitForJobIn("failed");
    const failureReports = analyticsService.track.mock.calls.filter(([, eventName]) => eventName === "lease_create_failed");
    expect(failureReports).toEqual([
      [
        actorId,
        "lease_create_failed",
        { category: "deployments", dseq: leases[0].dseq, providers: [leases[0].provider], errorCode: "manifest_not_delivered", failureStage: "provider" },
        { insertId: expect.stringMatching(/^lease_create_failed:/) }
      ]
    ]);
  });

  it("creates a team wallet's leases with that wallet for a member who still has access to its project, from the definition another member filed", async () => {
    const { createInBackground, findActivity, awaitCompleted, signerService, providerService, wallet, actorId } = await setup({ inTeam: true });

    await createInBackground();

    await awaitCompleted();
    expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(expect.objectContaining({ id: wallet.id, userId: null }), expect.any(Array), {
      actingUserId: actorId
    });
    expect(providerService.sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: expect.stringContaining('"name":"web"') }));
    expect(await findActivity()).toMatchObject({ userId: actorId, status: "succeeded" });
  });

  it.each([
    { change: "was removed from the team", revoke: "membership" },
    { change: "lost access to the deployment's project", revoke: "projectGrant" },
    { change: "saw the team deleted", revoke: "team" }
  ] as const)("signs nothing and records the lease as failed without a retry for a member who $change since the lease was queued", async ({ revoke }) => {
    const { createInBackground, findActivity, awaitCompleted, signerService, providerService } = await setup({ inTeam: true, revoke });

    await createInBackground();

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(0);
    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(providerService.sendManifest).not.toHaveBeenCalled();
    expect(await findActivity()).toMatchObject({ status: "failed", meta: { error: ACCESS_REVOKED } });
  });

  it("records as succeeded a lease an earlier attempt landed on chain, even for a member removed from the team since", async () => {
    const { createInBackground, findActivity, awaitCompleted, signerService, providerService } = await setup({
      inTeam: true,
      revoke: "membership",
      leaseOnChain: "active"
    });

    await createInBackground();

    await awaitCompleted();
    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(signerService.followUpLandedLeases).toHaveBeenCalled();
    expect(providerService.sendManifest).toHaveBeenCalledTimes(1);
    expect(await findActivity()).toMatchObject({ status: "succeeded" });
  });

  it("records a refusal on the first attempt as failed with its reason and ends the job", async () => {
    const { createInBackground, findActivity, awaitCompleted, signerService } = await setup();
    signerService.assertCanBroadcastByUserWallet.mockRejectedValue(createError(402, "Not enough credits to create this lease"));

    await createInBackground();

    await awaitCompleted();
    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(await findActivity()).toMatchObject({
      status: "failed",
      meta: { error: { code: "lease_create_failed", message: "Not enough credits to create this lease" } }
    });
  });

  it("records the failure with its reason once the last attempt fails", async () => {
    const { createInBackground, findActivity, waitForJobIn, providerService } = await setup();
    providerService.sendManifest.mockRejectedValue(createError(503, "Provider service is temporarily unavailable"));

    await createInBackground({ retryLimit: 0 });

    await waitForJobIn("failed");
    expect(await findActivity()).toMatchObject({ status: "failed", meta: { error: { code: "manifest_not_delivered" } } });
  });

  it("records a manifest the provider refused as invalid as failed with its reason and ends the job without a retry", async () => {
    const { createInBackground, findActivity, awaitCompleted, providerService, leases } = await setup();
    providerService.sendManifest.mockRejectedValue(
      createError(422, "refused", { errorCode: "provider_manifest_invalid", data: { reason: "invalid manifest: zero global services" } })
    );

    await createInBackground({ retryLimit: 3, retryDelay: 3600 });

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(0);
    expect(await findActivity()).toMatchObject({
      status: "failed",
      meta: {
        error: {
          code: "provider_manifest_invalid",
          message: `The lease for deployment ${leases[0].dseq} exists, but provider ${leases[0].provider} refused its manifest (invalid manifest: zero global services). Sending it again cannot help: close the deployment to stop paying for it, and deploy again with a corrected SDL.`
        }
      }
    });
  });

  it("records that a lease closed before its provider received the manifest, rather than blaming its closed bid", async () => {
    const { createInBackground, findActivity, awaitCompleted, bidHttpService, wallet, leases } = await setup({ leaseOnChain: "closed" });
    const closedBid = createBid({ owner: wallet.address!, ...leases[0] });
    closedBid.bid.state = "closed";
    bidHttpService.list.mockResolvedValue([closedBid]);

    await createInBackground();

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(0);
    expect(await findActivity()).toMatchObject({
      status: "failed",
      meta: {
        error: {
          code: LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE,
          message: `The lease for deployment ${leases[0].dseq} was created, but it closed before provider ${leases[0].provider} received its manifest. Close the deployment and deploy again.`
        }
      }
    });
  });

  it("records a lease that closed while its manifest went undelivered as failed on the retry that finds it closed, and ends the job", async () => {
    const { createInBackground, findActivity, awaitCompleted, providerService, leaseHttpService, bidHttpService, wallet, leases } = await setup();
    const closedBid = createBid({ owner: wallet.address!, ...leases[0] });
    closedBid.bid.state = "closed";
    const closedLease = createLeaseApiResponse({ owner: wallet.address!, ...leases[0], state: "closed" });
    providerService.sendManifest.mockImplementationOnce(async () => {
      leaseHttpService.list.mockResolvedValue({ leases: [closedLease], pagination: { next_key: null, total: "1" } });
      bidHttpService.list.mockResolvedValue([closedBid]);
      throw createError(502, "Provider is temporarily unavailable");
    });

    await createInBackground({ retryLimit: 3, retryDelay: 1 });

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(1);
    expect(await findActivity()).toMatchObject({ status: "failed", meta: { error: { code: LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE } } });
  });

  it("matches a one-click deploy again without the provider that closed its lease before taking the manifest, and ends the job", async () => {
    const {
      createInBackground,
      queueReconcile,
      findActivity,
      awaitCompleted,
      providerService,
      leaseHttpService,
      bidHttpService,
      signerService,
      analyticsService,
      wallet,
      actorId,
      leases,
      activityId
    } = await setup({ oneClickPick: "console" });
    const closedBid = createBid({ owner: wallet.address!, ...leases[0] });
    closedBid.bid.state = "closed";
    const closedLease = createLeaseApiResponse({ owner: wallet.address!, ...leases[0], state: "closed" });
    providerService.sendManifest.mockImplementationOnce(async () => {
      leaseHttpService.list.mockResolvedValue({ leases: [closedLease], pagination: { next_key: null, total: "1" } });
      bidHttpService.list.mockResolvedValue([closedBid]);
      throw createError(502, "Provider is temporarily unavailable");
    });
    await queueReconcile();

    await createInBackground({ retryLimit: 3, retryDelay: 1 });

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(1);
    expect(await findActivity()).toMatchObject({ status: "pending", meta: { dseq: leases[0].dseq, providers: [] } });
    expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(
      expect.objectContaining({ address: wallet.address }),
      [expect.objectContaining({ typeUrl: "/akash.deployment.v1beta4.MsgStartGroup" })],
      { actingUserId: actorId }
    );
    const [match] = await findJobRows(AutoLease[JOB_NAME], { singletonKey: autoLeaseKeyFor({ owner: wallet.address!, dseq: leases[0].dseq }) });
    expect(match).toMatchObject({ state: "created", data: expect.objectContaining({ activityId, excludedProviders: [leases[0].provider] }) });
    const [reconcile] = await findJobRows(ReconcileLeaseCreate[JOB_NAME], { singletonKey: reconcileLeaseCreateKeyFor(activityId) });
    expect(reconcile?.state).toBe("cancelled");
    expect(analyticsService.track.mock.calls).toEqual([
      [
        actorId,
        "onboarding_lease_rematched",
        { category: "onboarding", dseq: leases[0].dseq, providers: [leases[0].provider] },
        { insertId: `onboarding_lease_rematched:${actorId}:${leases[0].dseq}` }
      ]
    ]);
  });

  it("ends a one-click match quietly when the deployment was closed before Console's lease landed", async () => {
    const { createInBackground, findActivity, awaitCompleted, bidHttpService, deploymentReaderService, analyticsService, wallet, actorId, leases } =
      await setup({ oneClickPick: "console" });
    const closedBid = createBid({ owner: wallet.address!, ...leases[0] });
    closedBid.bid.state = "closed";
    bidHttpService.list.mockResolvedValue([closedBid]);
    deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
      mock<DeploymentResponse>({ deployment: mock<DeploymentResponse["deployment"]>({ state: "closed" }) })
    );

    await createInBackground();

    const job = await awaitCompleted();
    expect(job.retry_count).toBe(0);
    expect(await findActivity()).toMatchObject({
      status: "failed",
      meta: { dseq: leases[0].dseq, providers: [], error: { code: "deployment_closed" } }
    });
    expect(analyticsService.track.mock.calls.map(([userId, event]) => [userId, event])).toEqual([
      [actorId, "lease_create_failed"],
      [actorId, "onboarding_match_cancelled"]
    ]);
  });

  it("keeps the activity pending while the lease still has retries to come", async () => {
    const { createInBackground, findActivity, waitForJobIn, providerService } = await setup();
    providerService.sendManifest.mockRejectedValue(createError(503, "Provider service is temporarily unavailable"));

    await createInBackground({ retryLimit: 3, retryDelay: 3600 });

    await waitForJobIn("retry");
    expect(await findActivity()).toMatchObject({ status: "pending" });
  });

  async function setup(input: { inTeam?: boolean; revoke?: Revocation; leaseOnChain?: "active" | "closed"; oneClickPick?: OneClickPick } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const activityRepository = container.resolve(ActivityRepository);
    const team = input.inTeam ? await seedTeamDeployment() : undefined;
    if (team && input.revoke) await team.revoke(input.revoke);
    const { actorId, wallet, dseq } = team ?? (await seedPersonalDeployment());
    const leases = [{ dseq, gseq: 1, oseq: 1, provider: createAkashAddress() }];
    const activity = await activityRepository.create(pendingLeaseActivityOf({ userId: actorId, leases }));
    const singletonKey = createLeaseKeyFor({ owner: wallet.address!, dseq });
    const onChain = input.leaseOnChain
      ? [createLeaseApiResponse({ owner: wallet.address!, dseq, gseq: 1, oseq: 1, provider: leases[0].provider, state: input.leaseOnChain })]
      : [];

    const leaseHttpService = container.resolve(LeaseHttpService);
    vi.spyOn(leaseHttpService, "list").mockResolvedValue({ leases: onChain, pagination: { next_key: null, total: String(onChain.length) } });
    const bidHttpService = container.resolve(BidHttpService);
    vi.spyOn(bidHttpService, "list").mockResolvedValue([]);
    const signerService = container.resolve(ManagedSignerService);
    vi.spyOn(signerService, "assertCanBroadcastByUserWallet").mockResolvedValue(undefined);
    vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockResolvedValue({ code: 0, hash: "ABCDEF", transactionHash: "ABCDEF", rawLog: "" });
    vi.spyOn(signerService, "followUpLandedLeases").mockResolvedValue(undefined);
    const providerService = container.resolve(ProviderService);
    vi.spyOn(providerService, "assertReachable").mockResolvedValue(undefined);
    vi.spyOn(providerService, "toProviderAuth").mockResolvedValue({ type: "jwt", token: "jwt-token" });
    vi.spyOn(providerService, "sendManifest").mockResolvedValue(true);
    const analyticsService = container.resolve(AnalyticsService);
    vi.spyOn(analyticsService, "track").mockReturnValue(undefined);
    const deploymentReaderService = container.resolve(DeploymentReaderService);
    vi.spyOn(deploymentReaderService, "findByWalletAndDseqWithoutProviderStatus").mockResolvedValue(
      mock<DeploymentResponse>({ deployment: mock<DeploymentResponse["deployment"]>({ state: "active" }) })
    );
    vi.spyOn(deploymentReaderService, "findListedByOwnerAndDseq").mockResolvedValue({
      deployment: mock<DeploymentInfo>({ groups: [{ id: { owner: wallet.address!, dseq, gseq: 1 }, state: "paused" }] as DeploymentInfo["groups"] }),
      leases: []
    });

    return {
      wallet,
      actorId,
      leases,
      activityId: activity.id,
      leaseHttpService: vi.mocked(leaseHttpService),
      bidHttpService: vi.mocked(bidHttpService),
      signerService: vi.mocked(signerService),
      deploymentReaderService: vi.mocked(deploymentReaderService),
      providerService: vi.mocked(providerService),
      analyticsService: vi.mocked(analyticsService),
      awaitCompleted: () => expectJobCompleted(CreateLease[JOB_NAME], { singletonKey }),
      createInBackground: async (retryOverrides: EnqueueOptions = {}) => {
        await enqueue(new CreateLease({ userId: actorId, ...leaseWalletRefOf(wallet), leases, activityId: activity.id, oneClickPick: input.oneClickPick }), {
          singletonKey,
          ...CREATE_LEASE_RETRY_OPTIONS,
          ...retryOverrides
        });
        await startWorkers();
      },
      queueReconcile: async () =>
        await enqueue(
          new ReconcileLeaseCreate({
            userId: actorId,
            ...leaseWalletRefOf(wallet),
            owner: wallet.address!,
            leases,
            activityId: activity.id,
            createLeaseJobId: "job-0"
          }),
          reconcileLeaseCreateOptionsFor(activity.id, new Date())
        ),
      findActivity: async () => await activityRepository.findById(activity.id),
      waitForJobIn: async (state: "failed" | "retry") =>
        await vi.waitFor(
          async () => {
            const [row] = await findJobRows(CreateLease[JOB_NAME], { singletonKey });
            expect(row?.state).toBe(state);
          },
          { timeout: 15_000, interval: 100 }
        )
    };
  }

  async function seedPersonalDeployment() {
    const { wallet } = await seedUserWithWallet();
    const dseq = createDseq();
    await seedDeploymentSetting({ userId: wallet.userId!, dseq, sdl: HELLO_WORLD_SDL, manifestVersion: "AAAA" });

    return { actorId: wallet.userId!, wallet, dseq };
  }

  async function seedTeamDeployment() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const { organization, user: filer } = await seedOrganizationWithOwner();
    const project = await seedProject({ organizationId: organization.id });
    const member = await seedUser();
    const membership = await seedOrganizationMember({ organizationId: organization.id, userId: member.id, role: "member" });
    const grant = await seedProjectMember({ organizationId: organization.id, projectId: project.id, userId: member.id, role: "member" });
    const wallet = await seedOrganizationWallet({ organizationId: organization.id, activatedAt: new Date() });
    const dseq = createDseq();
    await seedDeploymentSetting({
      userId: filer.id,
      organizationId: organization.id,
      projectId: project.id,
      dseq,
      sdl: HELLO_WORLD_SDL,
      manifestVersion: "AAAA"
    });

    const revocations: Record<Revocation, () => Promise<unknown>> = {
      membership: () => db.delete(resolveTable("OrganizationMembers")).where(eq(resolveTable("OrganizationMembers").id, membership.id)),
      projectGrant: () => db.delete(resolveTable("ProjectMembers")).where(eq(resolveTable("ProjectMembers").id, grant.id)),
      team: () =>
        db
          .update(resolveTable("Organizations"))
          .set({ deletedAt: new Date() })
          .where(eq(resolveTable("Organizations").id, organization.id))
    };

    return { actorId: member.id, wallet, dseq, revoke: async (revocation: Revocation) => await revocations[revocation]() };
  }
});
