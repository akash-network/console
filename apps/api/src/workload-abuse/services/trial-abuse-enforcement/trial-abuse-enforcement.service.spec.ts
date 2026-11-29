import type { AuthzHttpService, DeploymentHttpService } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { RpcMessageService } from "@src/billing/services/rpc-message-service/rpc-message.service";
import type { TrialGrantClaimService } from "@src/billing/services/trial-grant-claim/trial-grant-claim.service";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { WalletGrantRevokerService } from "@src/billing/services/wallet-grant-revoker/wallet-grant-revoker.service";
import type { CreateLogger, TxService } from "@src/core";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { CloseWalletDeploymentsService } from "@src/deployment/services/close-wallet-deployments/close-wallet-deployments.service";
import type { DeploymentWriterService } from "@src/deployment/services/deployment-writer/deployment-writer.service";
import { ABUSE_LOCK_REASON, BLOCKED_DOMAIN_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import type { WorkloadAbuseDetectionRepository } from "@src/workload-abuse/repositories/workload-abuse-detection/workload-abuse-detection.repository";
import type { TrialWorkloadProbeJobService } from "@src/workload-abuse/services/trial-workload-probe-job/trial-workload-probe-job.service";
import type { WorkloadAbuseInstrumentationService } from "@src/workload-abuse/services/workload-abuse-instrumentation/workload-abuse-instrumentation.service";
import { TrialAbuseEnforcementService } from "./trial-abuse-enforcement.service";

import { createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

const GRANTER = "akash1funding";
const DETECTION_ID = "detection-1";
const REVOKE_DEPOSIT = mock<ReturnType<RpcMessageService["getRevokeDepositDeploymentGrantMsg"]>>({ typeUrl: "/cosmos.authz.v1beta1.MsgRevoke" });
const REVOKE_FEE = mock<ReturnType<RpcMessageService["getRevokeAllowanceMsg"]>>({ typeUrl: "/cosmos.feegrant.v1beta1.MsgRevokeAllowance" });

describe(TrialAbuseEnforcementService.name, () => {
  it("revokes the deposit grant, closes every open deployment, revokes the fee grant, locks the wallet, then cancels its probes, in that order", async () => {
    const { service, wallet, calls, userWalletRepository, detectionRepository, instrumentation, analyticsService } = setup({ openDseqs: ["11", "22"] });

    const outcome = await service.enforce({ wallet, detectionId: DETECTION_ID });

    expect(calls).toEqual(["tx:begin", "lockRow", "revoke:deposit", "close:11", "close:22", "revoke:fee", "lock", "cancelProbes", "tx:commit"]);
    expect(userWalletRepository.lockForAbuse).toHaveBeenCalledWith(wallet.id, ABUSE_LOCK_REASON);
    expect(outcome).toEqual({ depositGrantRevoked: true, feeGrantRevoked: true, closedDseqs: ["11", "22"] });
    expect(detectionRepository.updateById).toHaveBeenNthCalledWith(1, DETECTION_ID, {
      action: "enforcing",
      enforcementError: null,
      updatedAt: expect.any(Date)
    });
    expect(detectionRepository.markWalletEnforced).toHaveBeenCalledWith(wallet.id);
    expect(instrumentation.recordEnforcement).toHaveBeenCalledWith("enforced");
    expect(analyticsService.track).toHaveBeenCalledWith(wallet.userId, "account_restricted", { reason: ABUSE_LOCK_REASON });
  });

  it("does not count a wipe that landed as failed when the bookkeeping after the lock throws", async () => {
    const { service, wallet, calls, detectionRepository, instrumentation } = setup({ openDseqs: [] });
    detectionRepository.markWalletEnforced.mockRejectedValue(new Error("db down"));

    await expect(service.enforce({ wallet, detectionId: DETECTION_ID })).rejects.toThrow("db down");

    expect(calls).toContain("lock");
    expect(detectionRepository.updateById).not.toHaveBeenCalledWith(DETECTION_ID, expect.objectContaining({ action: "enforcement_failed" }));
    expect(instrumentation.recordEnforcement).not.toHaveBeenCalledWith("failed");
  });

  it("skips a revoke the chain no longer holds and tolerates one it reports as already gone", async () => {
    const { service, wallet, signerService, calls } = setup({ openDseqs: [], hasDepositGrant: false, hasFeeGrant: true });
    signerService.executeFundingTx.mockRejectedValueOnce(new Error("failed to execute message; message index: 0: authorization not found"));

    const outcome = await service.enforce({ wallet, detectionId: DETECTION_ID });

    expect(signerService.executeFundingTx).toHaveBeenCalledTimes(1);
    expect(signerService.executeFundingTx).toHaveBeenCalledWith([REVOKE_FEE]);
    expect(calls).toEqual(["tx:begin", "lockRow", "lock", "cancelProbes", "tx:commit"]);
    expect(outcome).toEqual({ depositGrantRevoked: false, feeGrantRevoked: true, closedDseqs: [] });
  });

  it("leaves a wallet that paid while waiting for its row alone and hands the detection back", async () => {
    const { service, wallet, calls, signerService, deploymentWriterService, userWalletRepository, detectionRepository, instrumentation } = setup({
      openDseqs: ["11"],
      paidUnderLock: true
    });

    const outcome = await service.enforce({ wallet, detectionId: DETECTION_ID });

    expect(outcome).toBeNull();
    expect(calls).toEqual(["tx:begin", "lockRow", "tx:commit"]);
    expect(signerService.executeFundingTx).not.toHaveBeenCalled();
    expect(deploymentWriterService.close).not.toHaveBeenCalled();
    expect(userWalletRepository.lockForAbuse).not.toHaveBeenCalled();
    expect(detectionRepository.markWalletEnforced).not.toHaveBeenCalled();
    expect(detectionRepository.updateById).toHaveBeenLastCalledWith(DETECTION_ID, { action: "detected", enforcementError: null, updatedAt: expect.any(Date) });
    expect(instrumentation.recordEnforcement).toHaveBeenCalledWith("skipped");
  });

  it("closes the other deployments, then fails the run when an escrow cannot settle yet, so the queue retries", async () => {
    const { service, wallet, deploymentWriterService, chainErrorService, userWalletRepository, detectionRepository, instrumentation } = setup({
      openDseqs: ["11", "22"]
    });
    const unsettleable = new Error("escrow settlement underflow");
    deploymentWriterService.close.mockImplementation(async (_wallet, dseq) => {
      if (dseq === "11") throw unsettleable;
      return true;
    });
    chainErrorService.isUnsettleableDeploymentError.mockImplementation(error => error === unsettleable);

    await expect(service.enforce({ wallet, detectionId: DETECTION_ID })).rejects.toThrow(/11 cannot be closed/);

    expect(deploymentWriterService.close).toHaveBeenCalledWith(wallet, "22", { reason: null });
    expect(userWalletRepository.lockForAbuse).not.toHaveBeenCalled();
    expect(detectionRepository.updateById).toHaveBeenLastCalledWith(DETECTION_ID, {
      action: "enforcement_failed",
      enforcementError: expect.stringContaining("11 cannot be closed"),
      updatedAt: expect.any(Date)
    });
    expect(instrumentation.recordEnforcement).toHaveBeenCalledWith("failed");
  });

  it("strips the NUL bytes out of the failure it records, since Postgres rejects them in text", async () => {
    const { service, wallet, signerService, detectionRepository } = setup({ openDseqs: [] });
    signerService.executeFundingTx.mockRejectedValueOnce(new Error("broadcast failed: raw_log=\u0000miner"));

    await expect(service.enforce({ wallet, detectionId: DETECTION_ID })).rejects.toThrow("broadcast failed");

    expect(detectionRepository.updateById).toHaveBeenLastCalledWith(DETECTION_ID, {
      action: "enforcement_failed",
      enforcementError: "broadcast failed: raw_log= miner",
      updatedAt: expect.any(Date)
    });
  });

  it("logs the enforcement failure and rethrows it when the failure itself cannot be recorded", async () => {
    const { service, wallet, signerService, detectionRepository, logger, instrumentation } = setup({ openDseqs: [] });
    const wipeError = new Error("account sequence mismatch");
    const recordError = new Error("invalid byte sequence for encoding UTF8");
    signerService.executeFundingTx.mockRejectedValueOnce(wipeError);
    detectionRepository.updateById.mockImplementation(async (_detectionId, payload) => {
      if (payload.action === "enforcement_failed") throw recordError;
    });

    await expect(service.enforce({ wallet, detectionId: DETECTION_ID })).rejects.toBe(wipeError);

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "TRIAL_WORKLOAD_ABUSE_ENFORCEMENT_FAILED", error: wipeError }));
    expect(logger.error).toHaveBeenCalledWith({ event: "TRIAL_WORKLOAD_ABUSE_ENFORCEMENT_RECORD_FAILED", detectionId: DETECTION_ID, error: recordError });
    expect(instrumentation.recordEnforcement).toHaveBeenCalledWith("failed");
  });

  it("leaves the wallet untouched and keeps its probes scheduled when a revoke fails for another reason", async () => {
    const { service, wallet, signerService, userWalletRepository, deploymentWriterService, probeJobService, analyticsService } = setup({ openDseqs: ["11"] });
    signerService.executeFundingTx.mockRejectedValueOnce(new Error("account sequence mismatch"));

    await expect(service.enforce({ wallet, detectionId: DETECTION_ID })).rejects.toThrow("account sequence mismatch");

    expect(deploymentWriterService.close).not.toHaveBeenCalled();
    expect(userWalletRepository.lockForAbuse).not.toHaveBeenCalled();
    expect(probeJobService.cancelForWallet).not.toHaveBeenCalled();
    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  describe("wipeTrialWallet", () => {
    it("locks the wallet with the reason it was given, without touching the detection ledger", async () => {
      const { service, wallet, userWalletRepository, detectionRepository, instrumentation, analyticsService } = setup({ openDseqs: ["11"] });

      const outcome = await service.wipeTrialWallet(wallet, BLOCKED_DOMAIN_LOCK_REASON);

      expect(userWalletRepository.lockForAbuse).toHaveBeenCalledWith(wallet.id, BLOCKED_DOMAIN_LOCK_REASON);
      expect(analyticsService.track).toHaveBeenCalledWith(wallet.userId, "account_restricted", { reason: BLOCKED_DOMAIN_LOCK_REASON });
      expect(outcome).toEqual({ depositGrantRevoked: true, feeGrantRevoked: true, closedDseqs: ["11"] });
      expect(detectionRepository.updateById).not.toHaveBeenCalled();
      expect(detectionRepository.markWalletEnforced).not.toHaveBeenCalled();
      expect(instrumentation.recordEnforcement).not.toHaveBeenCalled();
    });

    it("leaves a wallet that paid under the row lock alone", async () => {
      const { service, wallet, userWalletRepository, analyticsService, trialGrantClaimService } = setup({ openDseqs: [], paidUnderLock: true });

      await expect(service.wipeTrialWallet(wallet, BLOCKED_DOMAIN_LOCK_REASON)).resolves.toBeNull();

      expect(userWalletRepository.lockForAbuse).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(trialGrantClaimService.assertNoGrantInFlight).not.toHaveBeenCalled();
    });

    it("revokes and locks nothing while the trial grant of the wallet it locked is in flight, so that grant cannot land after the wipe", async () => {
      const { service, wallet, calls, userWalletRepository, analyticsService, trialGrantClaimService } = setup({ openDseqs: ["11"] });
      const grantInFlight = new Error("grant in flight");
      trialGrantClaimService.assertNoGrantInFlight.mockImplementation(() => {
        throw grantInFlight;
      });

      await expect(service.wipeTrialWallet(wallet, BLOCKED_DOMAIN_LOCK_REASON)).rejects.toBe(grantInFlight);

      expect(trialGrantClaimService.assertNoGrantInFlight).toHaveBeenCalledWith({ ...wallet, isTrialing: true });
      expect(calls).toEqual(["tx:begin", "lockRow"]);
      expect(userWalletRepository.lockForAbuse).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("closes a deployment the chain holds open without any lease, before the fee grant that pays for the close goes", async () => {
      const { service, wallet, calls, deploymentHttpService } = setup({ openDseqs: ["1789632785526"] });

      const outcome = await service.wipeTrialWallet(wallet, BLOCKED_DOMAIN_LOCK_REASON);

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith({ owner: wallet.address, state: "active" });
      expect(calls).toEqual(["tx:begin", "lockRow", "revoke:deposit", "close:1789632785526", "revoke:fee", "lock", "cancelProbes", "tx:commit"]);
      expect(outcome).toEqual({ depositGrantRevoked: true, feeGrantRevoked: true, closedDseqs: ["1789632785526"] });
    });
  });

  function setup(input: { openDseqs: string[]; hasDepositGrant?: boolean; hasFeeGrant?: boolean; paidUnderLock?: boolean }) {
    const wallet = createInitializedUserWallet({ isTrialing: true });
    const calls: string[] = [];

    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => {
      calls.push("tx:begin");
      const result = await cb();
      calls.push("tx:commit");
      return result;
    });

    const txManagerService = mock<TxManagerService>();
    txManagerService.getFundingWalletAddress.mockResolvedValue(GRANTER);
    const authzHttpService = mock<AuthzHttpService>();
    authzHttpService.hasDepositDeploymentGrant.mockResolvedValue(input.hasDepositGrant ?? true);
    authzHttpService.hasFeeAllowance.mockResolvedValue(input.hasFeeGrant ?? true);
    const rpcMessageService = mock<RpcMessageService>();
    rpcMessageService.getRevokeDepositDeploymentGrantMsg.mockReturnValue(REVOKE_DEPOSIT);
    rpcMessageService.getRevokeAllowanceMsg.mockReturnValue(REVOKE_FEE);
    const signerService = mock<ManagedSignerService>();
    signerService.executeFundingTx.mockImplementation(async messages => {
      calls.push(messages[0] === REVOKE_DEPOSIT ? "revoke:deposit" : "revoke:fee");
      return mock<Awaited<ReturnType<ManagedSignerService["executeFundingTx"]>>>();
    });
    const deploymentHttpService = mock<DeploymentHttpService>();
    deploymentHttpService.findAll.mockResolvedValue({
      deployments: input.openDseqs.map(dseq => createDeploymentInfoSeed({ owner: wallet.address, dseq })),
      pagination: { next_key: null, total: String(input.openDseqs.length) }
    });
    const deploymentWriterService = mock<DeploymentWriterService>();
    deploymentWriterService.close.mockImplementation(async (_wallet, dseq) => {
      calls.push(`close:${dseq}`);
      return true;
    });
    const chainErrorService = mock<ChainErrorService>();
    chainErrorService.isUnsettleableDeploymentError.mockReturnValue(false);
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findOneByAndLock.mockImplementation(async () => {
      calls.push("lockRow");
      return { ...wallet, isTrialing: !input.paidUnderLock };
    });
    userWalletRepository.lockForAbuse.mockImplementation(async () => {
      calls.push("lock");
    });
    const detectionRepository = mock<WorkloadAbuseDetectionRepository>();
    const probeJobService = mock<TrialWorkloadProbeJobService>();
    probeJobService.cancelForWallet.mockImplementation(async () => {
      calls.push("cancelProbes");
      return 0;
    });
    const instrumentation = mock<WorkloadAbuseInstrumentationService>();
    const analyticsService = mock<AnalyticsService>();
    const trialGrantClaimService = mock<TrialGrantClaimService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new TrialAbuseEnforcementService(
      new WalletGrantRevokerService(txManagerService, authzHttpService, rpcMessageService, signerService),
      new CloseWalletDeploymentsService(deploymentHttpService, deploymentWriterService, chainErrorService),
      userWalletRepository,
      detectionRepository,
      probeJobService,
      instrumentation,
      txService,
      analyticsService,
      trialGrantClaimService,
      createLogger
    );

    return {
      service,
      wallet,
      calls,
      signerService,
      deploymentHttpService,
      deploymentWriterService,
      chainErrorService,
      userWalletRepository,
      detectionRepository,
      probeJobService,
      instrumentation,
      analyticsService,
      trialGrantClaimService,
      logger
    };
  }
});
