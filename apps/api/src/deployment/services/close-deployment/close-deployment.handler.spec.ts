import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";
import createError from "http-errors";

import type { ActivityService } from "@src/activity/services/activity/activity.service";
import type { WalletInitialized } from "@src/billing/repositories";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import {
  ACCESS_REVOKED_ERROR_CODE,
  type MemberDeploymentAccessService
} from "@src/deployment/services/member-deployment-access/member-deployment-access.service";
import { closedActivityOf, failedCloseActivityOf } from "@src/deployment/utils/close-activity/close-activity";
import { CloseDeploymentHandler } from "./close-deployment.handler";

describe(CloseDeploymentHandler.name, () => {
  const PAYLOAD = { userId: "user-1", dseq: "100", activityId: "activity-1", version: 1 as const };
  const KEY = { userId: "user-1", owner: "akash1owner", dseq: "100" };
  const REVOKED = createError(403, "You no longer have access to this deployment.", { errorCode: ACCESS_REVOKED_ERROR_CODE });

  it("keeps one close per deployment across queued, retrying and running jobs", () => {
    const { handler } = setup();

    expect(handler.policy).toBe("exclusive");
  });

  it("asks only for the right to sign with the wallet of the user who asked for the close", () => {
    const { handler } = setup();

    expect(handler.requiresPermission(PAYLOAD)).toEqual([{ action: "sign", subject: "UserWallet", conditions: { userId: "user-1" } }]);
  });

  it("asks only for the right to sign with the organization's wallet the close names", () => {
    const { handler } = setup();

    expect(handler.requiresPermission({ ...PAYLOAD, walletId: 7 })).toEqual([{ action: "sign", subject: "UserWallet", conditions: { id: 7 } }]);
  });

  it("closes with the organization's wallet the close names", async () => {
    const { handler, walletReaderService, deploymentWriterService, wallet } = setup();

    await handler.handle({ ...PAYLOAD, walletId: 7 }, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(walletReaderService.getWalletById).toHaveBeenCalledWith(7);
    expect(walletReaderService.getWalletByUserId).not.toHaveBeenCalled();
    expect(deploymentWriterService.close).toHaveBeenCalledWith(wallet, "100", { actingUserId: "user-1", assertMayStillSign: expect.any(Function) });
  });

  it("settles a team deployment's close in the acting member's feed under the organization wallet's key, as the request opened it", async () => {
    const { handler, walletReaderService, activityService, wallet } = setup();
    walletReaderService.getWalletById.mockResolvedValue({ ...wallet, userId: null, address: "akash1team" });

    await handler.handle({ ...PAYLOAD, walletId: 7 }, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf({ userId: "user-1", owner: "akash1team", dseq: "100" }));
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", expect.objectContaining({ dedupeKey: "deployment_close.akash1team.100" }));
  });

  it("leaves the activity to the reconcile check when the wallet to close with cannot be read on the last attempt", async () => {
    const { handler, walletReaderService, deploymentWriterService, activityService } = setup();
    const failure = createError(404, "UserWallet Not Found");
    walletReaderService.getWalletByUserId.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(failure);

    expect(deploymentWriterService.close).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("closes the deployment and records the close as succeeded", async () => {
    const { handler, walletReaderService, deploymentWriterService, activityService, wallet } = setup();

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(walletReaderService.getWalletByUserId).toHaveBeenCalledWith("user-1");
    expect(walletReaderService.getWalletById).not.toHaveBeenCalled();
    expect(deploymentWriterService.close).toHaveBeenCalledWith(wallet, "100", { actingUserId: "user-1", assertMayStillSign: expect.any(Function) });
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf(KEY));
  });

  it("records the close as succeeded when the deployment had already been closed", async () => {
    const { handler, deploymentWriterService, activityService } = setup();
    deploymentWriterService.close.mockResolvedValue(false);

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf(KEY));
  });

  it("keeps the bulk close it was part of when the close succeeds", async () => {
    const { handler, activityService } = setup();

    await handler.handle({ ...PAYLOAD, batchId: "batch-1" }, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf({ ...KEY, batchId: "batch-1" }));
  });

  it("keeps the bulk close it was part of when the last attempt fails", async () => {
    const { handler, deploymentWriterService, activityService } = setup();
    const failure = createError(400, "Deployment is not open");
    deploymentWriterService.close.mockRejectedValue(failure);

    await expect(handler.handle({ ...PAYLOAD, batchId: "batch-1" }, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(failure);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedCloseActivityOf({ ...KEY, batchId: "batch-1" }, failure));
  });

  it("leaves an activity that is no longer pending alone", async () => {
    const { handler, deploymentWriterService, activityService } = setup({ pending: false });

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(activityService.isPending).toHaveBeenCalledWith("activity-1");
    expect(deploymentWriterService.close).not.toHaveBeenCalled();
    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("leaves a failed attempt with retries to come for the next one to settle", async () => {
    const { handler, deploymentWriterService, activityService } = setup();
    const failure = new Error("node unreachable");
    deploymentWriterService.close.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 7, retryLimit: 8 })).rejects.toBe(failure);

    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("records the last failed attempt with its reason", async () => {
    const { handler, deploymentWriterService, activityService } = setup();
    const failure = createError(402, "Not enough credits to close this deployment");
    deploymentWriterService.close.mockRejectedValue(failure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(failure);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedCloseActivityOf(KEY, failure));
  });

  it("never records a close that went through as failed when writing its success fails on the last attempt", async () => {
    const { handler, activityService } = setup();
    const writeFailure = new Error("connection terminated");
    activityService.settle.mockRejectedValueOnce(writeFailure);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(writeFailure);

    expect(activityService.settle).toHaveBeenCalledTimes(1);
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf(KEY));
  });

  it("keeps a last attempt with an undecided outcome pending under its hash", async () => {
    const { handler, deploymentWriterService, activityService } = setup();
    const undecided = new TxOutcomeUnknownError("ABCDEF");
    deploymentWriterService.close.mockRejectedValue(undecided);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(undecided);

    expect(activityService.settle).toHaveBeenCalledWith(
      "activity-1",
      expect.objectContaining({ status: "pending", meta: { dseq: "100", txHash: "ABCDEF" }, dedupeKey: "deployment_close.akash1owner.100" })
    );
  });

  it("hands the close a check that the member may still sign with the organization's wallet", async () => {
    const { handler, memberDeploymentAccessService, deploymentWriterService, wallet } = setup();

    await handler.handle({ ...PAYLOAD, walletId: 7 }, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(deploymentWriterService.close).toHaveBeenCalledWith(wallet, "100", { actingUserId: "user-1", assertMayStillSign: expect.any(Function) });
    expect(memberDeploymentAccessService.assertMayStillSign).toHaveBeenCalledWith({ userId: "user-1", walletId: 7, dseq: "100" });
  });

  it("checks a close with the member's own wallet without naming a wallet", async () => {
    const { handler, memberDeploymentAccessService } = setup();

    await handler.handle(PAYLOAD, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(memberDeploymentAccessService.assertMayStillSign).toHaveBeenCalledWith({ userId: "user-1", walletId: undefined, dseq: "100" });
  });

  it("records a close an earlier attempt landed as succeeded without checking the member's access", async () => {
    const { handler, memberDeploymentAccessService, deploymentWriterService, activityService } = setup();
    memberDeploymentAccessService.assertMayStillSign.mockRejectedValue(REVOKED);
    deploymentWriterService.close.mockResolvedValue(false);

    await handler.handle({ ...PAYLOAD, walletId: 7 }, { id: "job-1", retryCount: 1, retryLimit: 8 });

    expect(memberDeploymentAccessService.assertMayStillSign).not.toHaveBeenCalled();
    expect(activityService.settle).toHaveBeenCalledWith("activity-1", closedActivityOf(KEY));
  });

  it("records the close as failed and ends the job once the member lost access, whatever attempts remain", async () => {
    const { handler, memberDeploymentAccessService, activityService } = setup();
    memberDeploymentAccessService.assertMayStillSign.mockRejectedValue(REVOKED);

    await handler.handle({ ...PAYLOAD, walletId: 7, batchId: "batch-1" }, { id: "job-1", retryCount: 0, retryLimit: 8 });

    expect(activityService.settle).toHaveBeenCalledTimes(1);
    expect(activityService.settle).toHaveBeenCalledWith(
      "activity-1",
      expect.objectContaining({
        status: "failed",
        meta: { dseq: "100", batchId: "batch-1", error: { code: ACCESS_REVOKED_ERROR_CODE, message: "You no longer have access to this deployment." } },
        dedupeKey: null
      })
    );
  });

  it("retries a check of the member's access that failed while attempts remain", async () => {
    const { handler, memberDeploymentAccessService, activityService } = setup();
    const outage = new Error("connection terminated");
    memberDeploymentAccessService.assertMayStillSign.mockRejectedValue(outage);

    await expect(handler.handle({ ...PAYLOAD, walletId: 7 }, { id: "job-1", retryCount: 7, retryLimit: 8 })).rejects.toBe(outage);

    expect(activityService.settle).not.toHaveBeenCalled();
  });

  it("records the close as failed when checking the member's access fails on the last attempt", async () => {
    const { handler, memberDeploymentAccessService, activityService } = setup();
    const outage = new Error("connection terminated");
    memberDeploymentAccessService.assertMayStillSign.mockRejectedValue(outage);

    await expect(handler.handle(PAYLOAD, { id: "job-1", retryCount: 8, retryLimit: 8 })).rejects.toBe(outage);

    expect(activityService.settle).toHaveBeenCalledWith("activity-1", failedCloseActivityOf(KEY, outage));
  });

  function setup(input?: { pending?: boolean }) {
    const wallet = mock<WalletInitialized>({ userId: "user-1", address: "akash1owner" });
    const walletReaderService = mock<WalletReaderService>();
    walletReaderService.getWalletByUserId.mockResolvedValue(wallet);
    walletReaderService.getWalletById.mockResolvedValue(wallet);
    const deploymentWriterService = mock<DeploymentWriterService>();
    deploymentWriterService.close.mockImplementation(async (_wallet, _dseq, request) => {
      if ("actingUserId" in request) await request.assertMayStillSign?.();
      return true;
    });
    const activityService = mock<ActivityService>();
    activityService.isPending.mockResolvedValue(input?.pending ?? true);

    const memberDeploymentAccessService = mock<MemberDeploymentAccessService>();
    memberDeploymentAccessService.assertMayStillSign.mockResolvedValue(undefined);

    const handler = new CloseDeploymentHandler(walletReaderService, deploymentWriterService, activityService, memberDeploymentAccessService);

    return { handler, walletReaderService, deploymentWriterService, activityService, memberDeploymentAccessService, wallet };
  }
});
