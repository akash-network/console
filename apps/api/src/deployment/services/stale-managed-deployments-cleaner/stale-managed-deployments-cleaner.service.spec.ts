import type { BalanceHttpService, LeaseHttpService, LeaseState, RpcLease } from "@akashnetwork/http-sdk";
import type { IndexedTx } from "@cosmjs/stargate";
import createError from "http-errors";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BillingConfig } from "@src/billing/providers";
import type { ManagedWalletRef, UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { ManagedUserWalletService, RpcMessageService } from "@src/billing/services";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { BlockRepository } from "@src/chain/repositories/block.repository";
import type { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import type { JobQueueService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { ErrorService } from "@src/core/services/error/error.service";
import type { DeploymentRepository, StaleDeployment } from "@src/deployment/repositories/deployment/deployment.repository";
import { autoLeaseKeyFor } from "@src/deployment/services/auto-lease/auto-lease.job";
import { createLeaseKeyFor } from "@src/deployment/services/create-lease/create-lease.job";
import type { DeploymentOrganizationActivityService } from "@src/deployment/services/deployment-organization-activity/deployment-organization-activity.service";
import type { SystemCloseActivityService } from "@src/deployment/services/system-close-activity/system-close-activity.service";
import type { FailoverWatchlistService } from "@src/failover/services/failover-watchlist/failover-watchlist.service";
import { StaleManagedDeploymentsCleanerService } from "./stale-managed-deployments-cleaner.service";

import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const UNSETTLEABLE_PANIC = "Query failed with (6): rpc error: code = Unknown desc = recovered: negative decimal coin amount: -2.000000000000000000";
const OWNER = "akash1test";
const UNSETTLEABLE_LOG = {
  event: "DEPLOYMENT_CLEAN_UP_UNSETTLEABLE",
  reason: "Deployment escrow cannot be settled yet; chain rejects close until it settles",
  owner: OWNER
};

const FEE_GRANT_REFUSED =
  "Broadcasting transaction failed with code 38 (codespace: sdk). Log: akash1master does not allow to pay fees for akash1test: fee-grant not found: not found";

describe(StaleManagedDeploymentsCleanerService.name, () => {
  describe("cleanUpForWallet", () => {
    it("cuts off well below the current height when no age override is passed", async () => {
      const { service, deploymentRepository, wallet } = setup({ currentHeight: 1_000_000 });

      await service.cleanUpForWallet(wallet);

      const cutoff = deploymentRepository.findStaleDeployments.mock.calls[0][0].staleBeforeHeight;
      expect(cutoff).toBeLessThan(1_000_000);
    });

    it("uses the current height as the cutoff when age 0 is passed so every lease-less deployment is stale", async () => {
      const { service, deploymentRepository, wallet } = setup({ currentHeight: 1_000_000 });

      await service.cleanUpForWallet(wallet, 0);

      expect(deploymentRepository.findStaleDeployments).toHaveBeenCalledWith({ owners: [wallet.address], staleBeforeHeight: 1_000_000 });
    });

    it("reads the chain height itself when called for a single wallet", async () => {
      const { service, blockRepository, wallet } = setup();

      await service.cleanUpForWallet(wallet, 0);

      expect(blockRepository.getLatestProcessedHeight).toHaveBeenCalledTimes(1);
    });

    it("does not broadcast when there are no stale deployments", async () => {
      const { service, managedSignerService, wallet } = setup({ staleDeployments: [] });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("closes all stale deployments in a single derived tx", async () => {
      const closeMsg = { typeUrl: "/close", value: {} };
      const { service, managedSignerService, rpcMessageService, wallet } = setup({ staleDeployments: ["1", "2"] });
      rpcMessageService.getCloseDeploymentMsg.mockReturnValue(closeMsg as never);

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(wallet.id, [closeMsg, closeMsg]);
    });

    it("splits a wallet's orphans across transactions so one close batch cannot outgrow a block", async () => {
      const dseqs = Array.from({ length: 45 }, (_, index) => String(index + 1));
      const { service, managedSignerService, systemCloseActivityService, wallet } = setup({ staleDeployments: dseqs });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(3);
      expect(managedSignerService.executeDerivedTx.mock.calls.map(([, messages]) => messages.length)).toEqual([20, 20, 5]);
      expect(systemCloseActivityService.record).toHaveBeenCalledTimes(45);
    });

    it("records each deployment the tx closed in the feed as Console's, because it had no lease", async () => {
      const { service, systemCloseActivityService, wallet } = setup({ staleDeployments: ["1", "2"] });

      await service.cleanUpForWallet(wallet, 0);

      expect(systemCloseActivityService.record.mock.calls).toEqual([
        [{ wallet: managedWalletOf(wallet), dseq: "1", reason: "no_lease" }],
        [{ wallet: managedWalletOf(wallet), dseq: "2", reason: "no_lease" }]
      ]);
    });

    it("records a team wallet's closes with the organization the deployments are filed under, so they reach the member behind each", async () => {
      const teamWallet = { ...createUserWallet({ id: 123, address: OWNER, organizationId: "team-org" }), userId: null };
      const { service, systemCloseActivityService } = setup({ staleDeployments: ["1"] });

      await service.cleanUpForWallet(teamWallet, 0);

      expect(systemCloseActivityService.record).toHaveBeenCalledWith({
        wallet: { id: 123, address: OWNER, userId: null, organizationId: "team-org" },
        dseq: "1",
        reason: "no_lease"
      });
    });

    it("leaves alone a deployment whose lease is still queued, retrying or being created, and closes the rest", async () => {
      const { service, managedSignerService, rpcMessageService, jobQueueService, wallet } = setup({
        staleDeployments: ["1", "2"],
        leasesUnderway: [{ owner: OWNER, dseq: "1" }]
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(jobQueueService.findPendingSingletonKeys).toHaveBeenCalledWith("CreateLease");
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
    });

    it("leaves alone a one-click deployment Console is still picking a provider for, and closes the rest", async () => {
      const { service, rpcMessageService, jobQueueService, wallet } = setup({
        staleDeployments: ["1", "2"],
        matchesUnderway: [{ owner: OWNER, dseq: "1" }]
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(jobQueueService.findPendingSingletonKeys).toHaveBeenCalledWith("AutoLease");
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
    });

    it("leaves alone a deployment that is moving to another provider, and closes the rest", async () => {
      const { service, rpcMessageService, failoverWatchlistService, wallet } = setup({ staleDeployments: ["1", "2"], betweenProviders: [`${OWNER}/1`] });

      await service.cleanUpForWallet(wallet, 0);

      expect(failoverWatchlistService.findBetweenProviders).toHaveBeenCalledWith([
        { owner: OWNER, dseq: "1" },
        { owner: OWNER, dseq: "2" }
      ]);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
    });

    it("closes a deployment whose dseq Console is picking a provider for under another owner", async () => {
      const { service, managedSignerService, wallet } = setup({ staleDeployments: ["1"], matchesUnderway: [{ owner: "akash1other", dseq: "1" }] });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
    });

    it("broadcasts nothing when the only lease-less deployment is still getting its lease", async () => {
      const { service, managedSignerService, wallet } = setup({ staleDeployments: ["1"], leasesUnderway: [{ owner: OWNER, dseq: "1" }] });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("closes a deployment whose dseq another owner is getting a lease for", async () => {
      const { service, managedSignerService, wallet } = setup({ staleDeployments: ["1"], leasesUnderway: [{ owner: "akash1other", dseq: "1" }] });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
    });

    it("reads no lease jobs when the wallet has no lease-less deployment", async () => {
      const { service, jobQueueService, wallet } = setup({ staleDeployments: [] });

      await service.cleanUpForWallet(wallet, 0);

      expect(jobQueueService.findPendingSingletonKeys).not.toHaveBeenCalled();
    });

    it("closes nothing when the lease jobs cannot be read", async () => {
      const readFailure = new Error("job table unavailable");
      const { service, managedSignerService, jobQueueService, wallet } = setup({ staleDeployments: ["1"] });
      jobQueueService.findPendingSingletonKeys.mockRejectedValue(readFailure);

      await expect(service.cleanUpForWallet(wallet, 0)).rejects.toBe(readFailure);

      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });
  });

  describe("hasAbandonedForWallet", () => {
    it("finds a lease-less deployment of the wallet older than the given age, without closing or reading the chain", async () => {
      const { service, deploymentRepository, managedSignerService, leaseHttpService, wallet } = setup({ currentHeight: 1_000_000, staleDeployments: ["1"] });

      expect(await service.hasAbandonedForWallet(wallet, 0)).toBe(true);
      expect(deploymentRepository.findStaleDeployments).toHaveBeenCalledWith({ owners: [wallet.address], staleBeforeHeight: 1_000_000 });
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(leaseHttpService.list).not.toHaveBeenCalled();
    });

    it("finds nothing when the wallet has no lease-less deployment", async () => {
      const { service, wallet } = setup({ staleDeployments: [] });

      expect(await service.hasAbandonedForWallet(wallet, 0)).toBe(false);
    });

    it("finds nothing when the only lease-less deployment is being matched to a provider", async () => {
      const orphan = { owner: OWNER, dseq: "1" };
      const { service, wallet } = setup({ orphans: [orphan], matchesUnderway: [orphan] });

      expect(await service.hasAbandonedForWallet(wallet, 0)).toBe(false);
    });

    it("cuts off well below the current height when no age override is passed", async () => {
      const { service, deploymentRepository, wallet } = setup({ currentHeight: 1_000_000 });

      await service.hasAbandonedForWallet(wallet);

      expect(deploymentRepository.findStaleDeployments.mock.calls[0][0].staleBeforeHeight).toBeLessThan(1_000_000);
    });
  });

  describe("when a deployment is already closed on chain", () => {
    it("drops the closed deployment and closes the rest in a second broadcast", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(buildDeploymentClosedAppError(1)).mockResolvedValueOnce(buildOkTx());
      const { service, logger, wallet } = setup({ staleDeployments: ["1", "2", "3"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(executeDerivedTx).toHaveBeenLastCalledWith(wallet.id, [
        expect.objectContaining({ value: expect.objectContaining({ dseq: "1" }) }),
        expect.objectContaining({ value: expect.objectContaining({ dseq: "3" }) })
      ]);
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_ALREADY_CLOSED", owner: OWNER, dseq: "2" });
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 1 });
    });

    it("files only the deployments the cleanup closed itself in the organization feed, as closed by the console", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(buildDeploymentClosedAppError(1)).mockResolvedValueOnce(buildOkTx());
      const { service, deploymentOrganizationActivityService, wallet } = setup({ staleDeployments: ["1", "2", "3"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(deploymentOrganizationActivityService.recordClosed.mock.calls).toEqual([
        [
          { wallet: { id: wallet.id, address: wallet.address, userId: wallet.userId, organizationId: wallet.organizationId }, dseq: "1" },
          { actorUserId: null, reason: null }
        ],
        [
          { wallet: { id: wallet.id, address: wallet.address, userId: wallet.userId, organizationId: wallet.organizationId }, dseq: "3" },
          { actorUserId: null, reason: null }
        ]
      ]);
    });

    it("files nothing in the organization feed when the close cannot land", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValue(new Error("node unreachable"));
      const { service, deploymentOrganizationActivityService, wallet } = setup({ staleDeployments: ["1"], executeDerivedTx });

      await expect(service.cleanUpForWallet(wallet, 0)).rejects.toThrow("node unreachable");

      expect(deploymentOrganizationActivityService.recordClosed).not.toHaveBeenCalled();
    });

    it("records only the deployments the landed tx closed in the feed, leaving out the one it dropped as already closed", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(buildDeploymentClosedAppError(1)).mockResolvedValueOnce(buildOkTx());
      const { service, systemCloseActivityService, wallet } = setup({ staleDeployments: ["1", "2", "3"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(systemCloseActivityService.record.mock.calls).toEqual([
        [{ wallet: managedWalletOf(wallet), dseq: "1", reason: "no_lease" }],
        [{ wallet: managedWalletOf(wallet), dseq: "3", reason: "no_lease" }]
      ]);
    });

    it("resolves quietly when the wallet's only orphan is already closed and the error carries no index", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(buildDeploymentClosedAppError());
      const { service, logger, errorLogger, wallet } = setup({ staleDeployments: ["7"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_ALREADY_CLOSED", owner: OWNER, dseq: "7" });
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 1 });
      expect(logger.error).not.toHaveBeenCalled();
      expect(errorLogger.error).not.toHaveBeenCalled();
    });

    it("reports success without an error when the whole batch is already closed", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValue(buildDeploymentClosedAppError(0));
      const { service, logger, errorLogger, systemCloseActivityService, wallet } = setup({ staleDeployments: ["1", "2"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(systemCloseActivityService.record).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 2 });
      expect(logger.error).not.toHaveBeenCalled();
      expect(errorLogger.error).not.toHaveBeenCalled();
    });

    it("rethrows into the wallet error handler when the reported index falls outside the batch", async () => {
      const error = buildDeploymentClosedAppError(7);
      const { service, managedSignerService, logger, errorLogger } = setup({
        staleDeployments: ["1", "2"],
        executeDerivedTx: vi.fn().mockRejectedValue(error)
      });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.ok).toBe(true);
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_ALREADY_CLOSED" }));
      expect(errorLogger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_ERROR", error }));
    });

    it("stops after the drop limit without reporting an error when too many deployments turn out closed", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValue(buildDeploymentClosedAppError(0));
      const { service, logger, errorLogger, wallet } = setup({
        staleDeployments: ["1", "2", "3", "4", "5"],
        executeDerivedTx
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(4);
      expect(logger.warn).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_DROP_LIMIT", owner: OWNER, remainingCount: 2 });
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS" }));
      expect(logger.error).not.toHaveBeenCalled();
      expect(errorLogger.error).not.toHaveBeenCalled();
    });

    it("still closes the survivors when the drop limit is reached on the last closed deployment", async () => {
      const executeDerivedTx = vi
        .fn()
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockResolvedValueOnce(buildOkTx());
      const { service, logger, wallet } = setup({
        staleDeployments: ["1", "2", "3", "4", "5"],
        executeDerivedTx
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(4);
      expect(executeDerivedTx).toHaveBeenLastCalledWith(wallet.id, [
        expect.objectContaining({ value: expect.objectContaining({ dseq: "4" }) }),
        expect.objectContaining({ value: expect.objectContaining({ dseq: "5" }) })
      ]);
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_DROP_LIMIT" }));
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 3 });
    });

    it("spends one drop budget across all of an owner's transactions rather than one per transaction", async () => {
      const executeDerivedTx = vi
        .fn()
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockResolvedValueOnce(buildOkTx())
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0));
      const dseqs = Array.from({ length: 25 }, (_, index) => String(index + 1));
      const { service, logger, wallet } = setup({ staleDeployments: dseqs, executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(5);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_DROP_LIMIT", owner: OWNER }));
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS" }));
    });

    it("treats a landed tx that reverted on a closed deployment as a failure and drops it", async () => {
      const revertedTx = mock<IndexedTx>({ code: 8, hash: "tx-hash", rawLog: "failed to execute message; message index: 0: Deployment closed" });
      const executeDerivedTx = vi.fn().mockResolvedValueOnce(revertedTx).mockResolvedValueOnce(buildOkTx());
      const { service, logger, wallet } = setup({ staleDeployments: ["1", "2"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_ALREADY_CLOSED", owner: OWNER, dseq: "1" });
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 1 });
    });

    it("composes the fee refill with the closed-deployment drop", async () => {
      const executeDerivedTx = vi
        .fn()
        .mockRejectedValueOnce(new Error(FEE_GRANT_REFUSED))
        .mockRejectedValueOnce(buildDeploymentClosedAppError(0))
        .mockResolvedValueOnce(buildOkTx());
      const { service, managedUserWalletService, logger, wallet } = setup({ staleDeployments: ["1", "2"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledTimes(1);
      expect(executeDerivedTx).toHaveBeenCalledTimes(3);
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 1 });
    });

    it("logs the unsettleable event when the re-broadcast after a drop hits the escrow underflow", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(buildDeploymentClosedAppError(0)).mockRejectedValueOnce(buildUnsettleableAppError());
      const { service, logger, systemCloseActivityService, wallet } = setup({ staleDeployments: ["1", "2"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(systemCloseActivityService.record).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_ALREADY_CLOSED", owner: OWNER, dseq: "1" });
      expect(logger.error).toHaveBeenCalledWith(UNSETTLEABLE_LOG);
    });
  });

  describe("cleanup", () => {
    it("asks the chain once per batch of wallets instead of once per wallet", async () => {
      const { service, deploymentRepository, blockRepository } = setup({ walletBatches: [5, 5, 3] });

      await service.cleanup({ concurrency: 3, dryRun: false });

      expect(deploymentRepository.findStaleDeployments).toHaveBeenCalledTimes(3);
      expect(blockRepository.getLatestProcessedHeight).toHaveBeenCalledTimes(1);
    });

    it("screens every wallet of a batch against the same cutoff in one call", async () => {
      const { service, deploymentRepository } = setup({ currentHeight: 1_000_000, walletBatches: [3] });

      await service.cleanup({ concurrency: 3, dryRun: false });

      const [{ owners, staleBeforeHeight }] = deploymentRepository.findStaleDeployments.mock.calls[0];
      expect(owners).toHaveLength(3);
      expect(staleBeforeHeight).toBeLessThan(1_000_000);
    });

    it("closes each owner's orphans in that owner's own transaction", async () => {
      const { service, managedSignerService } = setup({
        orphans: [
          { owner: "akash1a", dseq: "1" },
          { owner: "akash1a", dseq: "2" },
          { owner: "akash1b", dseq: "3" }
        ],
        walletIdsByAddress: { akash1a: 11, akash1b: 22 }
      });

      await service.cleanup({ concurrency: 2, dryRun: false });

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(11, [
        expect.objectContaining({ value: expect.objectContaining({ dseq: "1" }) }),
        expect.objectContaining({ value: expect.objectContaining({ dseq: "2" }) })
      ]);
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(22, [expect.objectContaining({ value: expect.objectContaining({ dseq: "3" }) })]);
    });

    it("records each owner's closes with that owner's wallet", async () => {
      const { service, systemCloseActivityService } = setup({
        orphans: [
          { owner: "akash1a", dseq: "1" },
          { owner: "akash1b", dseq: "2" }
        ],
        walletIdsByAddress: { akash1a: 11, akash1b: 22 }
      });

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(systemCloseActivityService.record).toHaveBeenCalledWith({
        wallet: expect.objectContaining({ id: 11, address: "akash1a" }),
        dseq: "1",
        reason: "no_lease"
      });
      expect(systemCloseActivityService.record).toHaveBeenCalledWith({
        wallet: expect.objectContaining({ id: 22, address: "akash1b" }),
        dseq: "2",
        reason: "no_lease"
      });
    });

    it("broadcasts nothing for a batch that holds no orphan", async () => {
      const { service, managedSignerService } = setup({ walletBatches: [4], orphans: [] });

      await service.cleanup({ concurrency: 2, dryRun: false });

      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("reports what it would close without broadcasting on a dry run", async () => {
      const { service, managedSignerService, systemCloseActivityService, logger } = setup({ orphans: [{ owner: OWNER, dseq: "9" }] });

      const result = await service.cleanup({ concurrency: 1, dryRun: true });

      expect(result.ok).toBe(true);
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(systemCloseActivityService.record).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_WOULD_CLOSE", owner: OWNER, dseqs: ["9"] });
    });

    it("leaves out of the sweep, dry run included, a deployment whose lease is still being created", async () => {
      const { service, managedSignerService, logger } = setup({
        orphans: [
          { owner: OWNER, dseq: "8" },
          { owner: OWNER, dseq: "9" }
        ],
        leasesUnderway: [{ owner: OWNER, dseq: "9" }]
      });

      await service.cleanup({ concurrency: 1, dryRun: true });
      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_WOULD_CLOSE", owner: OWNER, dseqs: ["8"] });
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(expect.any(Number), [expect.objectContaining({ value: { dseq: "8" } })]);
    });

    it("closes nothing in a batch and fails the run when the lease jobs cannot be read", async () => {
      const { service, managedSignerService, jobQueueService } = setup({ orphans: [{ owner: OWNER, dseq: "9" }] });
      jobQueueService.findPendingSingletonKeys.mockRejectedValue(new Error("job table unavailable"));

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.err).toBe(true);
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("carries on to the other owners and still succeeds when one of them fails", async () => {
      const failure = new Error("some unexpected failure");
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(buildOkTx());
      const { service, logger, errorLogger } = setup({
        orphans: [
          { owner: "akash1a", dseq: "1" },
          { owner: "akash1b", dseq: "2" }
        ],
        walletIdsByAddress: { akash1a: 11, akash1b: 22 },
        executeDerivedTx
      });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(result.ok).toBe(true);
      expect(errorLogger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_ERROR", error: failure }));
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SWEEP_END", failedOwners: 1, screenFailures: 0 }));
    });

    it("succeeds without an error when every owner closes", async () => {
      const { service } = setup({ orphans: [{ owner: OWNER, dseq: "1" }] });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.ok).toBe(true);
    });

    it("reports how long the sweep took", async () => {
      const { service, logger } = setup();

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SWEEP_END", durationMs: expect.any(Number) }));
    });

    it("carries on to the next batch but fails the run when screening one of them fails", async () => {
      const screenFailure = new Error("chain db timed out");
      const { service, deploymentRepository, logger } = setup({ walletBatches: [2, 2] });
      deploymentRepository.findStaleDeployments.mockRejectedValueOnce(screenFailure).mockResolvedValueOnce([]);

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(deploymentRepository.findStaleDeployments).toHaveBeenCalledTimes(2);
      expect(result.err).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SWEEP_END", screenFailures: 1, failedOwners: 0 }));
    });

    it("logs the unsettleable event and swallows the error without refilling fees or retrying", async () => {
      const { service, managedSignerService, managedUserWalletService, logger, errorLogger } = setup({
        executeDerivedTx: vi.fn().mockRejectedValue(buildUnsettleableAppError())
      });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.ok).toBe(true);
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(UNSETTLEABLE_LOG);
      expect(errorLogger.error).not.toHaveBeenCalled();
    });

    it("refills fees and retries when the master wallet no longer pays the wallet's fees", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(new Error(FEE_GRANT_REFUSED)).mockResolvedValueOnce(buildOkTx());
      const { service, managedUserWalletService, managedSignerService, logger, wallet } = setup({ executeDerivedTx });

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledTimes(1);
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(managedSignerService, {
        address: wallet.address,
        derivationIndex: wallet.id,
        limits: { fees: 1000 }
      });
      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("logs the unsettleable event when the fee-authorized retry hits the escrow underflow", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValueOnce(new Error(FEE_GRANT_REFUSED)).mockRejectedValueOnce(buildUnsettleableAppError());
      const { service, managedUserWalletService, logger } = setup({ executeDerivedTx });

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledTimes(1);
      expect(executeDerivedTx).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledWith(UNSETTLEABLE_LOG);
    });
  });

  describe("when the indexer trails the chain", () => {
    it("refuses to sweep rather than read a leased deployment as an orphan", async () => {
      const { service, deploymentRepository, managedSignerService, logger } = setup({ currentHeight: 1_000_000, chainHeight: 1_000_500 });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.err).toBe(true);
      expect(deploymentRepository.findStaleDeployments).not.toHaveBeenCalled();
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_INDEXER_LAGGING", chainHeight: 1_000_500, indexedHeight: 1_000_000 })
      );
    });

    it("sweeps when the indexer is within the tolerated lag", async () => {
      const { service, deploymentRepository } = setup({ currentHeight: 1_000_000, chainHeight: 1_000_050 });

      const result = await service.cleanup({ concurrency: 1, dryRun: false });

      expect(result.ok).toBe(true);
      expect(deploymentRepository.findStaleDeployments).toHaveBeenCalled();
    });
  });

  describe("when the chain holds a lease the indexer has not recorded yet", () => {
    it("leaves alone a trial deployment with an active lease on chain and closes the rest", async () => {
      const { service, rpcMessageService, managedSignerService, leaseHttpService, wallet } = setup({
        staleDeployments: ["1", "2"],
        liveLeasesOnChain: [{ dseq: "1", state: "active" }]
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: OWNER, dseq: "1", state: "active", pagination: { limit: 1 } });
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledTimes(1);
    });

    it("leaves alone a deployment whose lease is in its reclamation grace period", async () => {
      const { service, rpcMessageService, leaseHttpService, wallet } = setup({
        staleDeployments: ["1", "2"],
        liveLeasesOnChain: [{ dseq: "1", state: "reclaiming" }]
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: OWNER, dseq: "1", state: "reclaiming", pagination: { limit: 1 } });
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
    });

    it("logs each deployment it leaves alone", async () => {
      const { service, logger, wallet } = setup({ staleDeployments: ["1"], liveLeasesOnChain: [{ dseq: "1", state: "active" }] });

      await service.cleanUpForWallet(wallet, 0);

      expect(logger.warn).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_LEASED_ON_CHAIN", owner: OWNER, dseq: "1" });
    });

    it("does not broadcast when every orphan the indexer reports is leased on chain", async () => {
      const { service, managedSignerService, systemCloseActivityService, wallet } = setup({
        staleDeployments: ["1", "2"],
        liveLeasesOnChain: [
          { dseq: "1", state: "active" },
          { dseq: "2", state: "active" }
        ]
      });

      await service.cleanUpForWallet(wallet, 0);

      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(systemCloseActivityService.record).not.toHaveBeenCalled();
    });

    it("closes nothing when the chain cannot be read", async () => {
      const { service, managedSignerService, leaseHttpService, wallet } = setup({ staleDeployments: ["1"] });
      leaseHttpService.list.mockRejectedValue(new Error("node unreachable"));

      await expect(service.cleanUpForWallet(wallet, 0)).rejects.toThrow("node unreachable");
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("leaves the deployment alone in the periodic sweep too", async () => {
      const { service, rpcMessageService } = setup({
        staleDeployments: ["1", "2"],
        liveLeasesOnChain: [{ dseq: "1", state: "active" }]
      });

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledTimes(1);
      expect(rpcMessageService.getCloseDeploymentMsg).toHaveBeenCalledWith(OWNER, "2");
    });

    it("leaves the deployment out of a dry run's report too", async () => {
      const { service, managedSignerService, logger } = setup({
        staleDeployments: ["1", "2"],
        liveLeasesOnChain: [{ dseq: "1", state: "active" }]
      });

      await service.cleanup({ concurrency: 1, dryRun: true });

      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_WOULD_CLOSE", owner: OWNER, dseqs: ["2"] });
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    });

    it("reports nothing on a dry run for an owner whose every orphan is leased on chain", async () => {
      const { service, logger } = setup({ staleDeployments: ["1"], liveLeasesOnChain: [{ dseq: "1", state: "active" }] });

      await service.cleanup({ concurrency: 1, dryRun: true });

      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_WOULD_CLOSE" }));
    });

    it("counts an owner whose chain read fails on a dry run as failed and still finishes the run", async () => {
      const { service, leaseHttpService, logger } = setup({ staleDeployments: ["1"] });
      leaseHttpService.list.mockRejectedValue(new Error("node unreachable"));

      const result = await service.cleanup({ concurrency: 1, dryRun: true });

      expect(result.ok).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_CLEAN_UP_SWEEP_END", failedOwners: 1, dryRun: true }));
    });
  });

  describe("when a close returns its deposit to the wallet's grant", () => {
    it("rewrites the wallet's limits from the chain once the close lands", async () => {
      const { service, userWalletRepository, balancesService, wallet } = setup({ staleDeployments: ["1", "2"] });

      await service.cleanUpForWallet(wallet, 0);

      expect(userWalletRepository.findById).toHaveBeenCalledWith(wallet.id);
      expect(balancesService.refreshUserWalletLimits.mock.calls).toEqual([[wallet]]);
    });

    it("rewrites the limits from the wallet as stored rather than as the caller last read it", async () => {
      const { service, userWalletRepository, balancesService, wallet } = setup({ staleDeployments: ["1"] });
      const storedWallet = { ...wallet, deploymentAllowance: 0 };
      userWalletRepository.findById.mockResolvedValue(storedWallet);

      await service.cleanUpForWallet({ ...wallet, deploymentAllowance: 500_000 }, 0);

      expect(balancesService.refreshUserWalletLimits.mock.calls).toEqual([[storedWallet]]);
    });

    it("rewrites each owner's limits in the periodic sweep", async () => {
      const { service, balancesService } = setup({
        orphans: [
          { owner: "akash1a", dseq: "1" },
          { owner: "akash1b", dseq: "2" }
        ],
        walletIdsByAddress: { akash1a: 11, akash1b: 22 }
      });

      await service.cleanup({ concurrency: 1, dryRun: false });

      expect(balancesService.refreshUserWalletLimits.mock.calls).toEqual([[expect.objectContaining({ id: 11 })], [expect.objectContaining({ id: 22 })]]);
    });

    it("rewrites the limits even when filing the closes in the feed fails", async () => {
      const filingFailure = new Error("activity table unavailable");
      const { service, balancesService, deploymentOrganizationActivityService, wallet } = setup({ staleDeployments: ["1"] });
      deploymentOrganizationActivityService.recordClosed.mockRejectedValue(filingFailure);

      await expect(service.cleanUpForWallet(wallet, 0)).rejects.toBe(filingFailure);

      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledTimes(1);
    });

    it("files the closes and reports a failed refresh without failing the cleanup", async () => {
      const refreshFailure = new Error("rest unavailable");
      const { service, balancesService, systemCloseActivityService, logger, wallet } = setup({ staleDeployments: ["1"] });
      balancesService.refreshUserWalletLimits.mockRejectedValue(refreshFailure);

      await service.cleanUpForWallet(wallet, 0);

      expect(logger.error).toHaveBeenCalledWith({ event: "WALLET_LIMITS_REFRESH_FAILED", walletId: wallet.id, error: refreshFailure });
      expect(systemCloseActivityService.record).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith({ event: "DEPLOYMENT_CLEAN_UP_SUCCESS", owner: OWNER, alreadyClosedCount: 0 });
    });

    it("leaves the limits alone when the wallet is no longer stored", async () => {
      const { service, userWalletRepository, balancesService, logger, wallet } = setup({ staleDeployments: ["1"] });
      userWalletRepository.findById.mockResolvedValue(undefined);

      await service.cleanUpForWallet(wallet, 0);

      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("leaves the limits alone when the close cannot land", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValue(new Error("node unreachable"));
      const { service, balancesService, wallet } = setup({ staleDeployments: ["1"], executeDerivedTx });

      await expect(service.cleanUpForWallet(wallet, 0)).rejects.toThrow("node unreachable");

      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });

    it("leaves the limits alone when every deployment turns out closed already", async () => {
      const executeDerivedTx = vi.fn().mockRejectedValue(buildDeploymentClosedAppError(0));
      const { service, balancesService, wallet } = setup({ staleDeployments: ["1", "2"], executeDerivedTx });

      await service.cleanUpForWallet(wallet, 0);

      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });

    it("leaves the limits alone on a dry run", async () => {
      const { service, balancesService } = setup({ orphans: [{ owner: OWNER, dseq: "9" }] });

      await service.cleanup({ concurrency: 1, dryRun: true });

      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });
  });

  function buildUnsettleableAppError() {
    return createError(400, "Deployment escrow cannot be settled yet", { originalError: new Error(UNSETTLEABLE_PANIC) });
  }

  function buildDeploymentClosedAppError(index?: number) {
    const rawMessage =
      index === undefined
        ? "Query failed with (6): rpc error: code = Unknown desc = Deployment closed"
        : `Query failed with (6): rpc error: code = Unknown desc = failed to execute message; message index: ${index}: Deployment closed`;

    return createError(400, "Deployment closed", { originalError: new Error(rawMessage) });
  }

  function buildOkTx() {
    return mock<IndexedTx>({ code: 0, hash: "tx-hash", rawLog: "success" });
  }

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: StaleManagedDeploymentsCleanerService.name });
  });

  it("creates the error service logger with the service context", () => {
    const { createErrorLogger } = setup();

    expect(createErrorLogger).toHaveBeenCalledWith({ context: ErrorService.name });
  });

  function managedWalletOf(wallet: UserWalletOutput): ManagedWalletRef {
    return { id: wallet.id, address: wallet.address!, userId: wallet.userId, organizationId: wallet.organizationId };
  }

  function setup(input?: {
    currentHeight?: number;
    chainHeight?: number;
    staleDeployments?: string[];
    orphans?: StaleDeployment[];
    walletBatches?: number[];
    walletIdsByAddress?: Record<string, number>;
    executeDerivedTx?: ManagedSignerService["executeDerivedTx"];
    leasesUnderway?: StaleDeployment[];
    betweenProviders?: string[];
    matchesUnderway?: StaleDeployment[];
    liveLeasesOnChain?: { dseq: string; state: LeaseState }[];
  }) {
    const wallet = createUserWallet({ id: 123, address: OWNER });
    const orphans = input?.orphans ?? (input?.staleDeployments ?? ["456"]).map(dseq => ({ owner: OWNER, dseq }));
    const walletIdsByAddress = input?.walletIdsByAddress ?? { [OWNER]: wallet.id };

    const walletBatches: ManagedWalletRef[][] = input?.walletBatches
      ? input.walletBatches.map((size, batch) =>
          Array.from({ length: size }, (_, index) => ({
            id: 1000 + batch * 10 + index,
            address: `akash1owner${batch}${index}`,
            userId: `user-${batch}${index}`,
            organizationId: null
          }))
        )
      : [
          Object.entries(walletIdsByAddress).map(([address, id]) => ({
            id,
            address,
            userId: id === wallet.id ? wallet.userId : `user-${id}`,
            organizationId: null
          }))
        ];

    const userWalletRepository = mock<UserWalletRepository>({
      findManagedIteratively: vi.fn(async function* () {
        for (const batch of walletBatches) yield batch;
      }) as UserWalletRepository["findManagedIteratively"]
    });
    userWalletRepository.findById.mockImplementation(async id => (id === wallet.id ? wallet : createUserWallet({ id })));
    const balancesService = mock<BalancesService>();
    const deploymentRepository = mock<DeploymentRepository>();
    const blockRepository = mock<BlockRepository>();
    const blockHttpService = mock<BlockHttpService>();
    const leaseHttpService = mock<LeaseHttpService>();
    const liveLeasesOnChain = input?.liveLeasesOnChain ?? [];
    leaseHttpService.list.mockImplementation(async ({ dseq, state }) => ({
      leases: liveLeasesOnChain.filter(lease => lease.dseq === dseq && lease.state === state).map(() => mock<RpcLease>()),
      pagination: { next_key: null, total: "0" }
    }));
    const rpcMessageService = mock<RpcMessageService>();
    const managedSignerService = mock<ManagedSignerService>({
      executeDerivedTx: input?.executeDerivedTx ?? vi.fn().mockResolvedValue(buildOkTx())
    });
    const managedUserWalletService = mock<ManagedUserWalletService>();
    const config = mock<BillingConfig>({ FEE_ALLOWANCE_REFILL_AMOUNT: 1000 });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const errorLogger = mock<ReturnType<CreateLogger>>();
    const createErrorLogger = vi.fn<CreateLogger>(() => errorLogger);
    const errorService = new ErrorService(createErrorLogger);
    const chainErrorService = new ChainErrorService(mock<BalanceHttpService>(), mock<BillingConfigService>(), mock<TxManagerService>());
    const deploymentOrganizationActivityService = mock<DeploymentOrganizationActivityService>();
    const systemCloseActivityService = mock<SystemCloseActivityService>();
    const jobQueueService = mock<JobQueueService>();
    const pendingKeysByJobName: Record<string, Set<string>> = {
      CreateLease: new Set((input?.leasesUnderway ?? []).map(createLeaseKeyFor)),
      AutoLease: new Set((input?.matchesUnderway ?? []).map(autoLeaseKeyFor))
    };
    jobQueueService.findPendingSingletonKeys.mockImplementation(async name => pendingKeysByJobName[name] ?? new Set());

    const failoverWatchlistService = mock<FailoverWatchlistService>({
      findBetweenProviders: vi.fn().mockResolvedValue(new Set(input?.betweenProviders ?? []))
    });

    const currentHeight = input?.currentHeight ?? 1_000_000;
    blockRepository.getLatestProcessedHeight.mockResolvedValue(currentHeight);
    blockHttpService.getCurrentHeight.mockResolvedValue(input?.chainHeight ?? currentHeight);
    deploymentRepository.findStaleDeployments.mockImplementation(async ({ owners }) => orphans.filter(orphan => owners.includes(orphan.owner)));
    rpcMessageService.getCloseDeploymentMsg.mockImplementation((_address, dseq) => ({ typeUrl: "/close", value: { dseq } }) as never);

    const service = new StaleManagedDeploymentsCleanerService(
      userWalletRepository,
      deploymentRepository,
      blockRepository,
      blockHttpService,
      leaseHttpService,
      rpcMessageService,
      managedSignerService,
      balancesService,
      config,
      managedUserWalletService,
      errorService,
      chainErrorService,
      deploymentOrganizationActivityService,
      systemCloseActivityService,
      jobQueueService,
      failoverWatchlistService,
      createLogger
    );

    return {
      service,
      wallet,
      userWalletRepository,
      deploymentRepository,
      blockRepository,
      blockHttpService,
      leaseHttpService,
      rpcMessageService,
      managedSignerService,
      balancesService,
      managedUserWalletService,
      chainErrorService,
      deploymentOrganizationActivityService,
      systemCloseActivityService,
      jobQueueService,
      failoverWatchlistService,
      logger,
      createLogger,
      errorLogger,
      createErrorLogger
    };
  }
});
