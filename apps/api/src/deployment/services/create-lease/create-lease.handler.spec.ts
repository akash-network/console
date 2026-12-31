import type { LoggerService } from "@akashnetwork/logging";
import createError from "http-errors";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ActivityService } from "@src/activity/services/activity/activity.service";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { DeploymentResponse } from "@src/deployment/http-schemas/deployment.schema";
import { AutoDeployAnalyticsService } from "@src/deployment/services/auto-deploy-analytics/auto-deploy-analytics.service";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE, type LeaseService, type QueuedLeaseSigner } from "@src/deployment/services/lease/lease.service";
import type { LeaseRematchService } from "@src/deployment/services/lease-rematch/lease-rematch.service";
import {
  ACCESS_REVOKED_ERROR_CODE,
  type MemberDeploymentAccessService
} from "@src/deployment/services/member-deployment-access/member-deployment-access.service";
import { createdLeaseActivityOf, failedLeaseActivityOf, unmatchedLeaseActivityOf } from "@src/deployment/utils/lease-activity/lease-activity";
import { CreateLeaseHandler } from "./create-lease.handler";

import { createInitializedUserWallet, createOrganizationWallet } from "@test/seeders/user-wallet.seeder";

describe(CreateLeaseHandler.name, () => {
  const LEASES = [{ dseq: "100", gseq: 1, oseq: 1, provider: "akash1provider" }];
  const PAYLOAD = { userId: "user-1", walletId: 7, leases: LEASES, activityId: "activity-1", version: 1 as const };
  const TEAM_PAYLOAD = { ...PAYLOAD, walletId: 8, organizationId: "team-org-1" };
  const KEY = { userId: "user-1", leases: LEASES };

  it("keeps one lease creation per deployment across queued, retrying and running jobs", () => {
    const { handler } = setup();

    expect(handler.policy).toBe("exclusive");
  });

  it("asks for the right to sign with the wallet the request resolved and to read the user's settings of the deployment", () => {
    const { handler } = setup();

    expect(handler.requiresPermission(PAYLOAD)).toEqual([
      { action: "sign", subject: "UserWallet", conditions: { id: 7 } },
      { action: "read", subject: "DeploymentSetting", conditions: { userId: "user-1", dseq: "100" } }
    ]);
  });

  it("asks to read a team wallet's deployment where its organization files it, whichever member filed it", () => {
    const { handler } = setup();

    expect(handler.requiresPermission(TEAM_PAYLOAD)).toEqual([
      { action: "sign", subject: "UserWallet", conditions: { id: 8 } },
      { action: "read", subject: "DeploymentSetting", conditions: { organizationId: "team-org-1", dseq: "100" } }
    ]);
  });

  it("creates the leases with the wallet the request resolved and records them as succeeded", async () => {
    const wallet = createInitializedUserWallet({ id: 7, userId: "user-1" });
    const { handler, walletReaderService, leaseService, activityService } = setup({ wallet });

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(walletReaderService.getWalletById).toHaveBeenCalledWith(7);
    expect(leaseService.createQueuedLeases).toHaveBeenCalledWith({ wallet, userId: "user-1", assertMayStillSign: expect.any(Function) }, LEASES);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", createdLeaseActivityOf(KEY));
  });

  it("creates a team wallet's leases with that wallet for the member who asked, settling the activity in that member's feed", async () => {
    const teamWallet = createOrganizationWallet({ id: 8, organizationId: "team-org-1" });
    const { handler, walletReaderService, leaseService, activityService } = setup({ wallet: teamWallet });

    await handler.handle(TEAM_PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(walletReaderService.getWalletById).toHaveBeenCalledWith(8);
    expect(leaseService.createQueuedLeases).toHaveBeenCalledWith({ wallet: teamWallet, userId: "user-1", assertMayStillSign: expect.any(Function) }, LEASES);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", expect.objectContaining({ userId: "user-1", status: "succeeded" }));
  });

  it("checks the member's access again for the wallet and deployment the request named when the lease service is about to sign", async () => {
    const { handler, leaseService, memberDeploymentAccessService } = setup({ wallet: createOrganizationWallet({ id: 8, organizationId: "team-org-1" }) });
    leaseService.createQueuedLeases.mockImplementation(async (signer: QueuedLeaseSigner) => await signer.assertMayStillSign());

    await handler.handle(TEAM_PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(memberDeploymentAccessService.assertMayStillSign).toHaveBeenCalledWith({ userId: "user-1", walletId: 8, dseq: "100" });
  });

  it("leaves the member's access unchecked until the lease service is about to sign", async () => {
    const { handler, memberDeploymentAccessService } = setup();

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(memberDeploymentAccessService.assertMayStillSign).not.toHaveBeenCalled();
  });

  it.each([
    { attempt: "the first attempt", retryCount: 0 },
    { attempt: "a retry", retryCount: 3 },
    { attempt: "the last attempt", retryCount: 6 }
  ])("records access the member lost as failed on $attempt and ends the job without a retry", async ({ retryCount }) => {
    const { handler, leaseService, activityService, logger } = setup();
    const revoked = createError(403, "You no longer have access to this deployment.", { errorCode: ACCESS_REVOKED_ERROR_CODE });
    leaseService.createQueuedLeases.mockRejectedValue(revoked);

    await handler.handle(TEAM_PAYLOAD, { id: "job-1", retryCount, retryLimit: 6 });

    expect(activityService.settle).toHaveBeenCalledTimes(1);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, revoked));
    expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_REFUSED", activityId: "activity-1", dseq: "100", error: revoked });
  });

  it.each([
    { attempt: "the first attempt", retryCount: 0 },
    { attempt: "a retry", retryCount: 3 },
    { attempt: "the last attempt", retryCount: 6 }
  ])("records a manifest the provider refused as invalid as failed on $attempt and ends the job without a retry", async ({ retryCount }) => {
    const { handler, leaseService, activityService, logger } = setup();
    const refused = createError(422, "The lease for deployment 100 exists, but provider akash1provider refused its manifest", {
      errorCode: "provider_manifest_invalid"
    });
    leaseService.createQueuedLeases.mockRejectedValue(refused);

    await handler.handle(PAYLOAD, { id: "job-1", retryCount, retryLimit: 6 });

    expect(activityService.settle).toHaveBeenCalledTimes(1);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, refused));
    expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_REFUSED", activityId: "activity-1", dseq: "100", error: refused });
  });

  it.each([
    { attempt: "the first attempt", retryCount: 0 },
    { attempt: "a retry", retryCount: 3 },
    { attempt: "the last attempt", retryCount: 6 }
  ])("records a lease that closed before its provider received the manifest as failed on $attempt and ends the job without a retry", async ({ retryCount }) => {
    const { handler, leaseService, activityService, logger } = setup();
    const closed = createError(409, "The lease for deployment 100 was created, but it closed before provider akash1provider received its manifest.", {
      errorCode: LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE
    });
    leaseService.createQueuedLeases.mockRejectedValue(closed);

    await handler.handle(PAYLOAD, { id: "job-1", retryCount, retryLimit: 6 });

    expect(activityService.settle).toHaveBeenCalledTimes(1);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, closed));
    expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_REFUSED", activityId: "activity-1", dseq: "100", error: closed });
  });

  describe("when the lease Console picked for a one-click deploy closed before its provider received the manifest", () => {
    const CONSOLE_PICK = { ...PAYLOAD, oneClickPick: "console" as const };

    it.each([
      { attempt: "the first attempt", retryCount: 0 },
      { attempt: "the last attempt", retryCount: 6 }
    ])("matches the deploy again without that provider on $attempt, leaving the activity pending", async ({ retryCount }) => {
      const { handler, leaseService, leaseRematchService, activityService, wallet } = setup();
      leaseService.createQueuedLeases.mockRejectedValue(closedBeforeManifest());

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount, retryLimit: 6 });

      expect(leaseRematchService.rematch).toHaveBeenCalledWith(
        { wallet, userId: "user-1", assertMayStillSign: expect.any(Function) },
        { activityId: "activity-1", dseq: "100", excludedProviders: ["akash1provider"] }
      );
      expect(activityService.settle).not.toHaveBeenCalled();
    });

    it.each([
      { case: "a provider the member picked", payload: { ...CONSOLE_PICK, oneClickPick: "user" as const } },
      { case: "a lease that settles no one-click deploy", payload: PAYLOAD },
      { case: "a deploy already matched again", payload: { ...CONSOLE_PICK, leases: [{ ...LEASES[0], oseq: 2 }] } },
      { case: "a deploy of several groups", payload: { ...CONSOLE_PICK, leases: [...LEASES, { ...LEASES[0], gseq: 2 }] } }
    ])("records $case as failed instead of matching it again", async ({ payload }) => {
      const { handler, leaseService, leaseRematchService, activityService } = setup();
      const closed = closedBeforeManifest();
      leaseService.createQueuedLeases.mockRejectedValue(closed);

      await handler.handle(payload, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(leaseRematchService.rematch).not.toHaveBeenCalled();
      expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf({ userId: "user-1", leases: payload.leases }, closed));
    });

    it("retries a match that could not start before the last attempt", async () => {
      const { handler, leaseService, leaseRematchService, activityService } = setup();
      const unavailable = createError(503, "Blockchain is unavailable");
      leaseService.createQueuedLeases.mockRejectedValue(closedBeforeManifest());
      leaseRematchService.rematch.mockRejectedValue(unavailable);

      await expect(handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 2, retryLimit: 6 })).rejects.toBe(unavailable);

      expect(activityService.settle).not.toHaveBeenCalled();
    });

    it("records the closed lease as failed when the match cannot start on the last attempt", async () => {
      const { handler, leaseService, leaseRematchService, activityService, logger } = setup();
      const closed = closedBeforeManifest();
      const unavailable = createError(503, "Blockchain is unavailable");
      leaseService.createQueuedLeases.mockRejectedValue(closed);
      leaseRematchService.rematch.mockRejectedValue(unavailable);

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 6, retryLimit: 6 });

      expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, closed));
      expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_REMATCH_FAILED", activityId: "activity-1", dseq: "100", error: unavailable });
    });
  });

  describe("when the deployment was closed before the lease Console picked for it landed", () => {
    const CONSOLE_PICK = { ...PAYLOAD, oneClickPick: "console" as const };
    const CANCELLED = unmatchedLeaseActivityOf({ userId: "user-1", dseq: "100" }, "deploymentClosed");

    it.each([
      { failure: "a refused bid", error: createError(400, "The selected bid is no longer open"), retryCount: 0 },
      { failure: "a lease closed before its manifest", error: closedBeforeManifest(), retryCount: 1 },
      { failure: "a server error", error: createError(500, "Failed query"), retryCount: 2 },
      { failure: "a manifest still undelivered", error: createError(404, "unreachable", { errorCode: "manifest_not_delivered" }), retryCount: 6 }
    ])("ends the match as closed on $failure, with no rematch and no retry", async ({ error, retryCount }) => {
      const { handler, leaseService, leaseRematchService, activityService, analyticsService } = setup({ deploymentState: "closed" });
      leaseService.createQueuedLeases.mockRejectedValue(error);

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount, retryLimit: 6 });

      expect(leaseRematchService.rematch).not.toHaveBeenCalled();
      expect(activityService.settle).toHaveBeenCalledTimes(1);
      expect(activityService.settle).toHaveBeenCalledWith("activity-1", CANCELLED);
      expect(analyticsService.track.mock.calls).toEqual([["user-1", "onboarding_match_cancelled", { category: "onboarding", dseq: "100" }]]);
    });

    it("reads the deployment with the wallet the request resolved", async () => {
      const { handler, leaseService, walletReaderService, deploymentReaderService, wallet } = setup({ deploymentState: "closed" });
      leaseService.createQueuedLeases.mockRejectedValue(createError(400, "The selected bid is no longer open"));

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(walletReaderService.getWalletById).toHaveBeenLastCalledWith(7);
      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).toHaveBeenCalledWith(wallet, "100");
    });

    it("logs the failure it set aside", async () => {
      const { handler, leaseService, logger } = setup({ deploymentState: "closed" });
      const refusal = createError(400, "The selected bid is no longer open");
      leaseService.createQueuedLeases.mockRejectedValue(refusal);

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(logger.info).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_CANCELLED", activityId: "activity-1", dseq: "100", error: refusal });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("reports nothing when another run settled the activity first", async () => {
      const { handler, leaseService, activityService, analyticsService } = setup({ deploymentState: "closed" });
      leaseService.createQueuedLeases.mockRejectedValue(createError(400, "The selected bid is no longer open"));
      activityService.settle.mockResolvedValue(false);

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it.each([
      { case: "a provider the member picked", payload: { ...PAYLOAD, oneClickPick: "user" as const } },
      { case: "a lease that settles no one-click deploy", payload: PAYLOAD }
    ])("still records $case as failed", async ({ payload }) => {
      const { handler, leaseService, activityService, deploymentReaderService } = setup({ deploymentState: "closed" });
      const refusal = createError(400, "The selected bid is no longer open");
      leaseService.createQueuedLeases.mockRejectedValue(refusal);

      await handler.handle(payload, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(deploymentReaderService.findByWalletAndDseqWithoutProviderStatus).not.toHaveBeenCalled();
      expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, refusal));
    });

    it("records the failure when the deployment's state cannot be read", async () => {
      const { handler, leaseService, activityService, deploymentReaderService, logger } = setup();
      const refusal = createError(400, "The selected bid is no longer open");
      const unavailable = createError(503, "Blockchain is unavailable");
      leaseService.createQueuedLeases.mockRejectedValue(refusal);
      deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockRejectedValue(unavailable);

      await handler.handle(CONSOLE_PICK, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, refusal));
      expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_STATE_LOOKUP_FAILED", dseq: "100", error: unavailable });
    });
  });

  it("records a wallet it can no longer read as failed on the first attempt and ends the job", async () => {
    const { handler, walletReaderService, leaseService, activityService } = setup();
    const missing = createError(404, "UserWallet Not Found");
    walletReaderService.getWalletById.mockRejectedValue(missing);

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, missing));
  });

  it.each([
    { failure: "a server error", error: createError(500, "Failed query") },
    { failure: "a failure that is not an http error", error: new Error("connection terminated") }
  ])("keeps the activity pending and retries a wallet read that failed with $failure while attempts remain", async ({ error }) => {
    const { handler, walletReaderService, leaseService, activityService } = setup();
    walletReaderService.getWalletById.mockRejectedValue(error);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 })).rejects.toBe(error);

    expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("records a wallet read that still fails on the last attempt and still fails the job", async () => {
    const { handler, walletReaderService, activityService } = setup();
    const failure = new Error("connection terminated");
    walletReaderService.getWalletById.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 6, retryLimit: 6 })).rejects.toBe(failure);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, failure));
  });

  it("does nothing once the activity has settled", async () => {
    const { handler, leaseService, activityService } = setup({ pending: false });

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(activityService.isPending).toHaveBeenCalledWith("activity-1");
    expect(leaseService.createQueuedLeases).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("records a refusal on the first attempt as failed at once and ends the job", async () => {
    const { handler, leaseService, activityService, logger } = setup();
    const refusal = createError(400, "The selected bid is no longer open");
    leaseService.createQueuedLeases.mockRejectedValue(refusal);

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, refusal));
    expect(logger.warn).toHaveBeenCalledWith({ event: "BACKGROUND_LEASE_REFUSED", activityId: "activity-1", dseq: "100", error: refusal });
  });

  it.each([
    { failure: "a refusal after an earlier attempt failed", error: createError(400, "The selected bid is no longer open"), retryCount: 1 },
    { failure: "a gateway error", error: createError(502, "unreachable", { errorCode: "provider_unreachable" }), retryCount: 0 },
    { failure: "a server error", error: createError(500, "Deployment could not be read, please retry"), retryCount: 0 },
    { failure: "an undecided outcome", error: new TxOutcomeUnknownError("ABCDEF"), retryCount: 0 },
    {
      failure: "a manifest the provider refused, since its lease exists",
      error: createError(400, "rejected", { errorCode: "manifest_not_delivered" }),
      retryCount: 0
    },
    { failure: "a failure that is not an http error", error: new Error("socket hang up"), retryCount: 0 }
  ])("keeps the activity pending and retries $failure while attempts remain", async ({ error, retryCount }) => {
    const { handler, leaseService, activityService } = setup();
    leaseService.createQueuedLeases.mockRejectedValue(error);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount, retryLimit: 6 })).rejects.toBe(error);

    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("records the failure on the last attempt and still fails the job", async () => {
    const { handler, leaseService, activityService } = setup();
    const failure = createError(400, "rejected", { errorCode: "manifest_not_delivered" });
    leaseService.createQueuedLeases.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 6, retryLimit: 6 })).rejects.toBe(failure);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, failure));
  });

  it("leaves a lease still undecided on the last attempt pending under its hash", async () => {
    const { handler, leaseService, activityService } = setup();
    const undecided = new TxOutcomeUnknownError("ABCDEF");
    leaseService.createQueuedLeases.mockRejectedValue(undecided);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 6, retryLimit: 6 })).rejects.toBe(undecided);

    expect(activityService.settle).toHaveBeenCalledWith(
      "activity-1",
      expect.objectContaining({ status: "pending", meta: expect.objectContaining({ txHash: "ABCDEF" }) })
    );
  });

  it("records a refusal as failed when run outside a worker", async () => {
    const { handler, leaseService, activityService } = setup();
    const refusal = createError(400, "The selected bid is no longer open");
    leaseService.createQueuedLeases.mockRejectedValue(refusal);

    await handler.handle(PAYLOAD);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, refusal));
  });

  it("treats a run outside a worker as its last attempt", async () => {
    const { handler, leaseService, activityService } = setup();
    const failure = new Error("socket hang up");
    leaseService.createQueuedLeases.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD)).rejects.toBe(failure);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedLeaseActivityOf(KEY, failure));
  });

  describe("when the lease settles a one-click deploy's match", () => {
    const ONE_CLICK_PAYLOAD = { ...PAYLOAD, oneClickPick: "console" as const };

    it("reports the lease created for the member who deployed, naming who picked the providers", async () => {
      const { handler, analyticsService } = setup();

      await handler.handle(ONE_CLICK_PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(analyticsService.track).toHaveBeenCalledTimes(1);
      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_lease_created", {
        category: "onboarding",
        dseq: "100",
        providers: ["akash1provider"],
        pickedBy: "console"
      });
    });

    it("reports a refused lease as a failed match with the refusal's code", async () => {
      const { handler, leaseService, analyticsService } = setup();
      leaseService.createQueuedLeases.mockRejectedValue(createError(400, "The selected bid is no longer open", { errorCode: "bid_closed" }));

      await handler.handle({ ...ONE_CLICK_PAYLOAD, oneClickPick: "user" }, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", {
        category: "onboarding",
        reason: "lease_failed",
        dseq: "100",
        providers: ["akash1provider"],
        errorCode: "bid_closed",
        pickedBy: "user"
      });
    });

    it("reports a lease that still fails on the last attempt as a failed match", async () => {
      const { handler, leaseService, analyticsService } = setup();
      const failure = new Error("socket hang up");
      leaseService.createQueuedLeases.mockRejectedValue(failure);

      await expect(handler.handle(ONE_CLICK_PAYLOAD, { id: "job-1", retryCount: 6, retryLimit: 6 })).rejects.toBe(failure);

      expect(analyticsService.track).toHaveBeenCalledWith("user-1", "onboarding_match_failed", expect.objectContaining({ reason: "lease_failed" }));
    });

    it("reports nothing for a failure it still retries", async () => {
      const { handler, leaseService, analyticsService } = setup();
      const failure = new Error("socket hang up");
      leaseService.createQueuedLeases.mockRejectedValue(failure);

      await expect(handler.handle(ONE_CLICK_PAYLOAD, { id: "job-1", retryCount: 2, retryLimit: 6 })).rejects.toBe(failure);

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("reports nothing for a lease still undecided on the last attempt", async () => {
      const { handler, leaseService, analyticsService } = setup();
      const undecided = new TxOutcomeUnknownError("ABCDEF");
      leaseService.createQueuedLeases.mockRejectedValue(undecided);

      await expect(handler.handle(ONE_CLICK_PAYLOAD, { id: "job-1", retryCount: 6, retryLimit: 6 })).rejects.toBe(undecided);

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("reports nothing when another run settled the activity first", async () => {
      const { handler, activityService, analyticsService } = setup();
      activityService.settle.mockResolvedValue(false);

      await handler.handle(ONE_CLICK_PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  it("reports nothing for a lease that settles no one-click deploy's match", async () => {
    const { handler, analyticsService } = setup();

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 6 });

    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  it("logs under its own name", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: CreateLeaseHandler.name });
  });

  function closedBeforeManifest() {
    return createError(409, "The lease for deployment 100 was created, but it closed before provider akash1provider received its manifest.", {
      errorCode: LEASE_CLOSED_BEFORE_MANIFEST_ERROR_CODE
    });
  }

  function setup(input?: {
    pending?: boolean;
    wallet?: ReturnType<typeof createInitializedUserWallet> | ReturnType<typeof createOrganizationWallet>;
    deploymentState?: "active" | "closed";
  }) {
    const wallet = input?.wallet ?? createInitializedUserWallet({ id: 7, userId: "user-1" });
    const walletReaderService = mock<WalletReaderService>();
    walletReaderService.getWalletById.mockResolvedValue(wallet);
    const leaseService = mock<LeaseService>();
    const deploymentReaderService = mock<DeploymentReaderService>();
    deploymentReaderService.findByWalletAndDseqWithoutProviderStatus.mockResolvedValue(
      mock<DeploymentResponse>({ deployment: mock<DeploymentResponse["deployment"]>({ state: input?.deploymentState ?? "active" }) })
    );
    const memberDeploymentAccessService = mock<MemberDeploymentAccessService>();
    const activityService = mock<ActivityService>();
    activityService.isPending.mockResolvedValue(input?.pending ?? true);
    activityService.settle.mockResolvedValue(true);
    const analyticsService = mock<AnalyticsService>();
    const leaseRematchService = mock<LeaseRematchService>();
    const logger = mock<LoggerService>();
    const createLogger = vi.fn(() => logger);

    const handler = new CreateLeaseHandler(
      walletReaderService,
      leaseService,
      activityService,
      memberDeploymentAccessService,
      new AutoDeployAnalyticsService(analyticsService),
      leaseRematchService,
      deploymentReaderService,
      createLogger
    );

    return {
      handler,
      wallet,
      walletReaderService,
      leaseService,
      activityService,
      memberDeploymentAccessService,
      analyticsService,
      leaseRematchService,
      deploymentReaderService,
      logger,
      createLogger
    };
  }
});
