import { mock } from "@akashnetwork/dev-config/test/mock";
import type { DeploymentInfo } from "@akashnetwork/http-sdk";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import createError from "http-errors";

import type { ActivityService } from "@src/activity/services/activity/activity.service";
import type { ManagedSignerService } from "@src/billing/services";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import type { CreateLogger, JobQueueService, TxService } from "@src/core";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { AutoDeployAnalyticsService } from "@src/deployment/services/auto-deploy-analytics/auto-deploy-analytics.service";
import { AutoLease } from "@src/deployment/services/auto-lease/auto-lease.job";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { UNKNOWN_DB_PLACEHOLDER } from "@src/deployment/services/fallback-deployment-reader/fallback-deployment-reader.service";
import { matchingLeaseActivityOf } from "@src/deployment/utils/lease-activity/lease-activity";
import { LeaseRematchService } from "./lease-rematch.service";

import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

describe(LeaseRematchService.name, () => {
  const NOW = new Date("2026-12-07T12:00:00.000Z");
  const REMATCH = { activityId: "activity-1", dseq: "100", excludedProviders: ["akash1hung"] };

  it("resumes each group the chain paused, signed as the member, so the deployment takes bids again", async () => {
    const { service, signer, signerService, rpcMessageService } = setup({ groupStates: ["paused", "open", "paused"] });

    await service.rematch(signer, REMATCH);

    expect(signerService.executeDecodedTxByUserWallet).toHaveBeenCalledWith(
      signer.wallet,
      [
        rpcMessageService.getStartGroupMsg({ owner: signer.wallet.address, dseq: "100", gseq: 1 }),
        rpcMessageService.getStartGroupMsg({ owner: signer.wallet.address, dseq: "100", gseq: 3 })
      ],
      { actingUserId: "member-1" }
    );
  });

  it("hands the activity back to Console's match, without the providers that failed, once the lease job has finished", async () => {
    const { service, signer, activityService, jobQueueService, txService } = setup();

    await service.rematch(signer, REMATCH);

    expect(txService.transaction).toHaveBeenCalledTimes(1);
    expect(jobQueueService.cancelCreatedBy).toHaveBeenCalledWith({ name: "ReconcileLeaseCreate", singletonKey: "reconcileLeaseCreate.activity-1" });
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", matchingLeaseActivityOf({ userId: "member-1", dseq: "100" }));
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(
      new AutoLease({
        userId: "member-1",
        walletId: signer.wallet.id,
        owner: signer.wallet.address,
        dseq: "100",
        activityId: "activity-1",
        startedAt: NOW.toISOString(),
        excludedProviders: ["akash1hung"]
      }),
      {
        singletonKey: `autoLease.${signer.wallet.address}.100`,
        startAfter: new Date(NOW.getTime() + 15_000),
        retryLimit: 3,
        retryBackoff: true,
        retryDelay: 5,
        retryDelayMax: 30
      }
    );
  });

  it("signs nothing when an earlier attempt already resumed every group, and still hands the activity to the match", async () => {
    const { service, signer, signerService, jobQueueService } = setup({ groupStates: ["open"] });

    await service.rematch(signer, REMATCH);

    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(AutoLease), expect.anything());
  });

  it("signs nothing for a deployment the chain no longer holds, and leaves the match to find it closed", async () => {
    const { service, signer, signerService, jobQueueService } = setup({ isDeploymentGone: true });

    await service.rematch(signer, REMATCH);

    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.any(AutoLease), expect.anything());
  });

  it("reports the deploy matched again once, with the provider whose lease failed, after the match was handed over", async () => {
    const { service, signer, analyticsService, txService } = setup();

    await service.rematch(signer, REMATCH);

    expect(analyticsService.track).toHaveBeenCalledTimes(1);
    expect(analyticsService.track).toHaveBeenCalledWith(
      "member-1",
      "onboarding_lease_rematched",
      { category: "onboarding", dseq: "100", providers: ["akash1hung"] },
      { insertId: "onboarding_lease_rematched:member-1:100" }
    );
    expect(vi.mocked(txService.transaction).mock.invocationCallOrder[0]).toBeLessThan(analyticsService.track.mock.invocationCallOrder[0]);
  });

  it("reports nothing when handing the activity back to the match failed", async () => {
    const { service, signer, analyticsService, txService } = setup();
    const unavailable = new Error("connection terminated");
    vi.mocked(txService.transaction).mockRejectedValue(unavailable);

    await expect(service.rematch(signer, REMATCH)).rejects.toBe(unavailable);

    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  it("touches nothing when only the database answered, since it reports a paused group as open", async () => {
    const { service, signer, signerService, activityService, jobQueueService } = setup({ isFromDatabase: true });

    await expect(service.rematch(signer, REMATCH)).rejects.toMatchObject({ status: 503 });

    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("touches nothing once the member lost access to the deployment", async () => {
    const { service, signer, signerService, activityService, jobQueueService } = setup();
    const revoked = createError(403, "Access revoked");
    vi.mocked(signer.assertMayStillSign).mockRejectedValue(revoked);

    await expect(service.rematch(signer, REMATCH)).rejects.toBe(revoked);

    expect(signerService.executeDecodedTxByUserWallet).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  it("leaves the activity with the lease job when the groups could not be resumed, so its retry tries again", async () => {
    const { service, signer, signerService, activityService, jobQueueService, analyticsService } = setup();
    const unavailable = createError(503, "Blockchain is unavailable");
    signerService.executeDecodedTxByUserWallet.mockRejectedValue(unavailable);

    await expect(service.rematch(signer, REMATCH)).rejects.toBe(unavailable);

    expect(jobQueueService.cancelCreatedBy).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  it("logs that the deploy is being matched again", async () => {
    const { service, signer, logger, createLogger } = setup();

    await service.rematch(signer, REMATCH);

    expect(createLogger).toHaveBeenCalledWith({ context: LeaseRematchService.name });
    expect(logger.info).toHaveBeenCalledWith({ event: "LEASE_REMATCH_STARTED", activityId: "activity-1", dseq: "100", excludedProviders: ["akash1hung"] });
  });

  function setup(input: { groupStates?: string[]; isDeploymentGone?: boolean; isFromDatabase?: boolean } = {}) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const wallet = createInitializedUserWallet({ organizationId: null });
    const signer = { wallet, userId: "member-1", assertMayStillSign: vi.fn(async () => undefined) };

    const groups = (input.groupStates ?? ["paused"]).map((state, index) => ({ id: { owner: wallet.address, dseq: "100", gseq: index + 1 }, state }));
    const deploymentReaderService = mock<DeploymentReaderService>();
    deploymentReaderService.findListedByOwnerAndDseq.mockResolvedValue(
      input.isDeploymentGone
        ? null
        : {
            deployment: mock<DeploymentInfo>({
              deployment: mock<DeploymentInfo["deployment"]>({ hash: input.isFromDatabase ? UNKNOWN_DB_PLACEHOLDER : "A1B2C3" }),
              groups: groups as DeploymentInfo["groups"]
            }),
            leases: []
          }
    );

    const signerService = mock<ManagedSignerService>();
    const billingConfig = mock<BillingConfigService>();
    const rpcMessageService = new RpcMessageService(billingConfig);
    const activityService = mock<ActivityService>();
    activityService.settle.mockResolvedValue(true);
    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockResolvedValue("job-2");
    const txService = mock<TxService>({ transaction: vi.fn(async callback => await callback()) as TxService["transaction"] });
    const analyticsService = mock<AnalyticsService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new LeaseRematchService(
      deploymentReaderService,
      signerService,
      rpcMessageService,
      activityService,
      jobQueueService,
      txService,
      new AutoDeployAnalyticsService(analyticsService),
      createLogger
    );

    return {
      service,
      signer,
      deploymentReaderService,
      signerService,
      rpcMessageService,
      activityService,
      jobQueueService,
      txService,
      analyticsService,
      logger,
      createLogger
    };
  }
});
