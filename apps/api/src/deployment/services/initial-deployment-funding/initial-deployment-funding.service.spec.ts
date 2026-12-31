import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { RpcMessageService } from "@src/billing/services";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { WalletReloadJobService } from "@src/billing/services/wallet-reload-job/wallet-reload-job.service";
import type { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import type { CreateLogger } from "@src/core";
import type { DeploymentSettingRepository, DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DrainingDeploymentOutput } from "@src/deployment/repositories/lease/lease.repository";
import { CachedBalance, type CachedBalanceService } from "@src/deployment/services/cached-balance/cached-balance.service";
import type { DeploymentCloseJobService } from "@src/deployment/services/deployment-close-job/deployment-close-job.service";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { DrainingDeploymentService } from "@src/deployment/services/draining-deployment/draining-deployment.service";
import type { ReconcileManagedTxJobService } from "@src/deployment/services/reconcile-managed-tx/reconcile-managed-tx-job.service";
import { ProjectBudgetExceededError } from "@src/organization/services/project-budget-enforcement/project-budget-enforcement.service";
import type { AccountStatus } from "@src/user/lib/account-status/account-status";
import type { UserRepository } from "@src/user/repositories";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { InitialDeploymentFundingService } from "./initial-deployment-funding.service";
import type { InitialDeploymentFundingInstrumentationService } from "./initial-deployment-funding-instrumentation.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createUser } from "@test/seeders/user.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(InitialDeploymentFundingService.name, () => {
  const CURRENT_HEIGHT = 1000;
  const INITIAL_RUNWAY_IN_H = 4;
  const INITIAL_RUNWAY_HEIGHT = CURRENT_HEIGHT + 600 * INITIAL_RUNWAY_IN_H;
  const MIN_DEPOSIT = 500_000;
  const DEDUP_COOLDOWN_IN_MIN = 60;
  const CLAIMED_AT = "2026-08-19 06:24:27.123456";

  it("throws when the lease is not visible on chain yet", async () => {
    const { service, drainingDeploymentService, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([]);

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("not visible on chain yet");

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
  });

  it("throws when the chain has the deployment but not its lease yet", async () => {
    const { service, drainingDeploymentService, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ blockRate: 0, predictedClosedHeight: 0, hasNoLease: true })]);

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("not visible on chain yet");

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
  });

  it("skips funding when a lease-less deployment has already closed instead of retrying for its lease", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ blockRate: 0, isClosed: true, hasNoLease: true })]);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("deployment_closed", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  it("skips funding when the deployment is closed", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ closedHeight: 900 })]);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("deployment_closed", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  it("skips funding when the deployment already holds the initial runway", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation, deploymentSettingRepository } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ predictedClosedHeight: INITIAL_RUNWAY_HEIGHT })]);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("sufficient_runway", {
      dseq: "123",
      address: "akash1owner",
      predictedClosedHeight: INITIAL_RUNWAY_HEIGHT,
      initialRunwayHeight: INITIAL_RUNWAY_HEIGHT
    });
    expect(deploymentSettingRepository.startRuntimeCountdown).not.toHaveBeenCalled();
  });

  it("funds a deployment holding just under the initial runway", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ predictedClosedHeight: INITIAL_RUNWAY_HEIGHT - 1 })]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(50);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).toHaveBeenCalledOnce();
    expect(instrumentation.recordSkipped).not.toHaveBeenCalledWith("sufficient_runway", expect.anything());
  });

  it("deposits the calculated top-up amount and schedules a wallet reload", async () => {
    const { service, drainingDeploymentService, rpcMessageService, managedSignerService, walletReloadJobService, instrumentation } = setup();
    const depositMessage = { typeUrl: "/akash.escrow.v1.MsgAccountDeposit", value: {} };
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    rpcMessageService.getDepositDeploymentMsg.mockReturnValue(depositMessage as ReturnType<RpcMessageService["getDepositDeploymentMsg"]>);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith({
      dseq: 123,
      amount: 500000,
      denom: "uakt",
      owner: "akash1owner",
      signer: "akash1owner"
    });
    expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(1, [depositMessage]);
    expect(walletReloadJobService.scheduleImmediate).toHaveBeenCalledWith({ walletId: 1 }, { triggeredByDeployment: true });
    expect(instrumentation.recordDeposit).toHaveBeenCalledWith(500000, "uakt", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  describe("when the wallet owner's account is not active", () => {
    it.each(["suspended", "terminated"] as const)("skips a personal wallet whose user is %s", async accountStatus => {
      const { service, drainingDeploymentService, managedSignerService, userRepository, instrumentation } = setup({ accountStatus });
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ id: "owner-1" });
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(instrumentation.recordSkipped).toHaveBeenCalledWith("account_not_active", { dseq: "123", address: "akash1owner", userId: "owner-1" });
    });

    it("still tops up a team wallet", async () => {
      const { service, drainingDeploymentService, managedSignerService, userRepository, userWalletRepository } = setup({ accountStatus: "suspended" });
      userWalletRepository.findById.mockResolvedValue(createOrganizationWallet({ id: 1, address: "akash1owner" }));
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalled();
    });
  });

  it("sizes the deposit to the initial runway from the same height as the runway check", async () => {
    const { service, drainingDeploymentService, blockHttpService } = setup();
    const deployment = createDrainingDeployment();
    drainingDeploymentService.findLeases.mockResolvedValue([deployment]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(drainingDeploymentService.calculateAmountToTargetRunway).toHaveBeenCalledWith(
      { ...deployment, runtimeEndsAt: null },
      CURRENT_HEIGHT,
      INITIAL_RUNWAY_IN_H
    );
    expect(blockHttpService.getCurrentHeight).toHaveBeenCalledTimes(1);
  });

  it("deposits only the gap up to the target for a partially funded deployment", async () => {
    const { service, drainingDeploymentService, rpcMessageService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(720000);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 720000 }));
  });

  it("records the deposit and tolerates a wallet reload scheduling failure without failing the job", async () => {
    const { service, drainingDeploymentService, managedSignerService, walletReloadJobService, instrumentation, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockResolvedValue({ code: 0, hash: "TESTHASH", rawLog: "[]" });
    walletReloadJobService.scheduleImmediate.mockRejectedValue(new Error("Failed to schedule wallet balance reload check"));

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).resolves.toBeUndefined();

    expect(instrumentation.recordDeposit).toHaveBeenCalledWith(500000, "uakt", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_WALLET_RELOAD_SCHEDULE_FAILED", walletId: 1, dseq: "123" }));
  });

  it("completes the job when logging the wallet reload scheduling failure itself throws", async () => {
    const { service, drainingDeploymentService, walletReloadJobService, instrumentation, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    walletReloadJobService.scheduleImmediate.mockRejectedValue(new Error("Failed to schedule wallet balance reload check"));
    logger.error.mockImplementation(() => {
      throw new Error("logger transport failure");
    });

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).resolves.toBeUndefined();

    expect(instrumentation.recordDeposit).toHaveBeenCalledWith(500000, "uakt", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  it("schedules a credits-low check after a successful deposit", async () => {
    const { service, drainingDeploymentService, walletReloadJobService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(walletReloadJobService.scheduleCreditsLowCheckIfAutoReloadOff).toHaveBeenCalledWith({ walletId: 1 });
  });

  it("schedules a credits-low check when funding skips on sufficient runway", async () => {
    const { service, drainingDeploymentService, walletReloadJobService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ predictedClosedHeight: INITIAL_RUNWAY_HEIGHT })]);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(walletReloadJobService.scheduleCreditsLowCheckIfAutoReloadOff).toHaveBeenCalledWith({ walletId: 1 });
  });

  it("schedules a credits-low check when funding skips on insufficient balance", async () => {
    const { service, drainingDeploymentService, cachedBalanceService, walletReloadJobService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(0, { headroom: 0, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(walletReloadJobService.scheduleCreditsLowCheckIfAutoReloadOff).toHaveBeenCalledWith({ walletId: 1 });
  });

  it("tolerates a credits-low schedule failure without failing the job", async () => {
    const { service, drainingDeploymentService, walletReloadJobService, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    walletReloadJobService.scheduleCreditsLowCheckIfAutoReloadOff.mockRejectedValue(new Error("connection reset"));

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_CREDITS_LOW_SCHEDULE_FAILED", walletId: 1, dseq: "123" }));
  });

  it("skips funding when auto top-up is disabled for the deployment", async () => {
    const { service, drainingDeploymentService, userWalletRepository, deploymentSettingRepository, managedSignerService, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    const wallet = createUserWallet({ id: 1, address: "akash1owner", userId: "user-1" });
    userWalletRepository.findById.mockResolvedValue(wallet);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(mock<DeploymentSettingsOutput>({ autoTopUpEnabled: false }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentSettingRepository.findOneOfWallet).toHaveBeenCalledWith(wallet, "123");
    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_SKIPPED", reason: "AUTO_TOP_UP_DISABLED" }));
  });

  it("anchors the runtime deadline even when auto top-up is off, so the close job can still honour it", async () => {
    const { service, drainingDeploymentService, userWalletRepository, deploymentSettingRepository, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    userWalletRepository.findById.mockResolvedValue(createUserWallet({ id: 1, address: "akash1owner", userId: "user-1" }));
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(
      createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt: null, autoTopUpEnabled: false })
    );

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentSettingRepository.startRuntimeCountdown).toHaveBeenCalledWith("setting-1");
    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
  });

  it("funds the deployment when auto top-up is explicitly enabled", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(mock<DeploymentSettingsOutput>({ autoTopUpEnabled: true }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).toHaveBeenCalledWith(1, expect.anything());
  });

  it("throws and skips the wallet reload when the deposit tx fails on-chain", async () => {
    const { service, drainingDeploymentService, managedSignerService, walletReloadJobService, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockResolvedValue({ code: 5, hash: "TESTHASH", rawLog: "insufficient funds" });

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("insufficient funds");

    expect(walletReloadJobService.scheduleImmediate).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_TX_FAILED", code: 5, txHash: "TESTHASH" }));
  });

  it("skips terminally when the deposit is rejected because the deployment escrow is closed", async () => {
    const { service, drainingDeploymentService, managedSignerService, chainErrorService, walletReloadJobService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockRejectedValue(new Error("Deployment closed"));
    chainErrorService.isDeploymentClosedError.mockReturnValue(true);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("deployment_closed", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
    expect(walletReloadJobService.scheduleImmediate).not.toHaveBeenCalled();
  });

  it("rethrows deposit errors unrelated to a closed deployment", async () => {
    const { service, drainingDeploymentService, managedSignerService, walletReloadJobService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockRejectedValue(new Error("Bad status on response: 503"));

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("Bad status on response: 503");

    expect(instrumentation.recordSkipped).not.toHaveBeenCalled();
    expect(walletReloadJobService.scheduleImmediate).not.toHaveBeenCalled();
  });

  it("skips terminally when the deposit tx lands with a closed account in the raw log", async () => {
    const { service, drainingDeploymentService, managedSignerService, chainErrorService, walletReloadJobService, instrumentation, logger } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockResolvedValue({ code: 5, hash: "TESTHASH", rawLog: "account closed" });
    chainErrorService.isDeploymentClosedError.mockReturnValue(true);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("deployment_closed", expect.objectContaining({ txHash: "TESTHASH" }));
    expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_TX_FAILED" }));
    expect(walletReloadJobService.scheduleImmediate).not.toHaveBeenCalled();
  });

  it("falls back to a descriptive error when the failed deposit tx has no raw log", async () => {
    const { service, drainingDeploymentService, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.executeDerivedTx.mockResolvedValue({ code: 5, hash: "TESTHASH", rawLog: "" });

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow(
      "Deposit tx TESTHASH failed on-chain with code 5"
    );
  });

  it("clamps the deposit to the fresh deployment limit", async () => {
    const { service, drainingDeploymentService, rpcMessageService, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(200000, { headroom: 0, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 200000 }));
  });

  it("skips funding when the deployment limit is exhausted", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(0, { headroom: 0, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith(
      "insufficient_balance",
      expect.objectContaining({ dseq: "123", address: "akash1owner", available: 0, spendable: 0 })
    );
  });

  it("leaves the balance headroom untouched when sizing the deposit", async () => {
    const { service, drainingDeploymentService, rpcMessageService, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(10_000_000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(10_000_000, { headroom: 5_000_000, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 5_000_000 }));
  });

  it("funds the full balance when it is at or below the headroom", async () => {
    const { service, drainingDeploymentService, rpcMessageService, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(10_000_000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(4_000_000, { headroom: 5_000_000, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 4_000_000 }));
  });

  it("funds the full balance when it sits exactly at the headroom", async () => {
    const { service, drainingDeploymentService, rpcMessageService, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(10_000_000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(5_000_000, { headroom: 5_000_000, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 5_000_000 }));
  });

  it("funds the full balance when what sits above the headroom is too small to be a deposit", async () => {
    const { service, drainingDeploymentService, rpcMessageService, cachedBalanceService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(10_000_000);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(5_300_000, { headroom: 5_000_000, minDeposit: MIN_DEPOSIT }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(rpcMessageService.getDepositDeploymentMsg).toHaveBeenCalledWith(expect.objectContaining({ amount: 5_300_000 }));
  });

  it("skips funding when the wallet is not found", async () => {
    const { service, drainingDeploymentService, userWalletRepository, managedSignerService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    userWalletRepository.findById.mockResolvedValue(undefined);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("wallet_not_found", expect.objectContaining({ walletId: 1, dseq: "123" }));
  });

  it("skips funding when the fee allowance is exhausted", async () => {
    const { service, drainingDeploymentService, managedSignerService, instrumentation } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    managedSignerService.ensureFeeGrants.mockResolvedValue(0);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("no_fee_allowance", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  it("starts the runtime countdown at lease start when the deployment already holds the initial runway", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, instrumentation } = setup();
    const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment({ predictedClosedHeight: INITIAL_RUNWAY_HEIGHT })]);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt: null }));
    deploymentSettingRepository.startRuntimeCountdown.mockResolvedValue(runtimeEndsAt);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentSettingRepository.startRuntimeCountdown).toHaveBeenCalledWith("setting-1");
    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("sufficient_runway", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
  });

  it("starts the runtime countdown at lease start when the deployment has an unanchored runtime limit", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository } = setup();
    const deployment = createDrainingDeployment();
    const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
    drainingDeploymentService.findLeases.mockResolvedValue([deployment]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt: null }));
    deploymentSettingRepository.startRuntimeCountdown.mockResolvedValue(runtimeEndsAt);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentSettingRepository.startRuntimeCountdown).toHaveBeenCalledWith("setting-1");
    expect(drainingDeploymentService.calculateAmountToTargetRunway).toHaveBeenCalledWith({ ...deployment, runtimeEndsAt }, CURRENT_HEIGHT, INITIAL_RUNWAY_IN_H);
  });

  it("schedules the close job at the deadline it just anchored", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, deploymentCloseJobService } = setup();
    const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt: null }));
    deploymentSettingRepository.startRuntimeCountdown.mockResolvedValue(runtimeEndsAt);

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentCloseJobService.schedule).toHaveBeenCalledWith(
      { deploymentSettingId: "setting-1", userId: "user-1", dseq: "123" },
      { startAfter: runtimeEndsAt, withCleanup: true }
    );
  });

  it("schedules no close job for a deployment without a runtime limit", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, deploymentCloseJobService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: null }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentCloseJobService.schedule).not.toHaveBeenCalled();
  });

  it("fails the funding job when the close job cannot be scheduled", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, deploymentCloseJobService, managedSignerService } = setup();
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt: null }));
    deploymentSettingRepository.startRuntimeCountdown.mockResolvedValue(new Date("2026-08-21T12:00:00.000Z"));
    deploymentCloseJobService.schedule.mockRejectedValue(new Error("queue unavailable"));

    await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("queue unavailable");

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
  });

  it("reuses an already anchored runtime deadline without rewriting it", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository } = setup();
    const deployment = createDrainingDeployment();
    const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
    drainingDeploymentService.findLeases.mockResolvedValue([deployment]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(deploymentSettingRepository.startRuntimeCountdown).not.toHaveBeenCalled();
    expect(drainingDeploymentService.calculateAmountToTargetRunway).toHaveBeenCalledWith({ ...deployment, runtimeEndsAt }, CURRENT_HEIGHT, INITIAL_RUNWAY_IN_H);
  });

  it("skips with runtime_limit_reached when the deployment is already funded to its deadline", async () => {
    const { service, drainingDeploymentService, deploymentSettingRepository, cachedBalanceService, managedSignerService, instrumentation } = setup();
    const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
    drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
    drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(0);
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt }));

    await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("runtime_limit_reached", { dseq: "123", address: "akash1owner", runtimeEndsAt });
    expect(cachedBalanceService.getFresh).not.toHaveBeenCalled();
    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
  });

  describe("funding claim", () => {
    it("claims the funding slot before depositing and keeps the claim when the full amount lands", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(deploymentSettingRepository.claimForFunding).toHaveBeenCalledExactlyOnceWith(["setting-1"], DEDUP_COOLDOWN_IN_MIN);
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledOnce();
      expect(deploymentSettingRepository.releaseFundingClaim).not.toHaveBeenCalled();
    });

    it("releases the claim when the runtime limit capped the deposit so extending that limit can be funded", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      drainingDeploymentService.isCappedByRuntimeLimit.mockReturnValue(true);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledOnce();
      expect(instrumentation.recordDeposit).toHaveBeenCalledWith(500000, "uakt", expect.anything());
      expect(deploymentSettingRepository.releaseFundingClaim).toHaveBeenCalledExactlyOnceWith([{ id: "setting-1", claimedAt: CLAIMED_AT }]);
    });

    it("measures a runtime cap against the initial runway the deposit was sized to", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository } = setup();
      const runtimeEndsAt = new Date("2026-08-21T12:00:00.000Z");
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting({ runtimeLimitHours: 6, runtimeEndsAt }));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(drainingDeploymentService.isCappedByRuntimeLimit).toHaveBeenCalledExactlyOnceWith({ runtimeEndsAt }, CURRENT_HEIGHT, INITIAL_RUNWAY_IN_H);
    });

    it("skips as recently funded when another pass holds the claim", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, cachedBalanceService, managedSignerService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      deploymentSettingRepository.claimForFunding.mockResolvedValue([]);

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(instrumentation.recordSkipped).toHaveBeenCalledWith("recently_funded", { dseq: "123", address: "akash1owner" });
      expect(cachedBalanceService.getFresh).not.toHaveBeenCalled();
      expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
      expect(deploymentSettingRepository.releaseFundingClaim).not.toHaveBeenCalled();
    });

    it("releases the claim after a capped deposit lands so landed credits can top the deployment up immediately", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, cachedBalanceService, managedSignerService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(300000, { headroom: 0, minDeposit: MIN_DEPOSIT }));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledOnce();
      expect(instrumentation.recordDeposit).toHaveBeenCalledWith(300000, "uakt", expect.anything());
      expect(deploymentSettingRepository.releaseFundingClaim).toHaveBeenCalledExactlyOnceWith([{ id: "setting-1", claimedAt: CLAIMED_AT }]);
    });

    it("releases the claim before rethrowing a failed deposit so retries are not read as recently funded", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      managedSignerService.executeDerivedTx.mockRejectedValue(new Error("network down"));

      await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("network down");

      expect(deploymentSettingRepository.releaseFundingClaim).toHaveBeenCalledExactlyOnceWith([{ id: "setting-1", claimedAt: CLAIMED_AT }]);
    });

    it("holds the claim and does not fail the job when the deposit outcome is undecided", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      managedSignerService.executeDerivedTx.mockRejectedValue(new TxOutcomeUnknownError("tx-hash"));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(deploymentSettingRepository.releaseFundingClaim).not.toHaveBeenCalled();
      expect(instrumentation.recordUndecidedTxOutcome).toHaveBeenCalledWith(expect.objectContaining({ dseq: "123", txHash: "tx-hash" }));
    });

    it("skips the deposit and releases the claim when the project's budget stops its top-ups", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      managedSignerService.executeDerivedTx.mockRejectedValue(new ProjectBudgetExceededError(["123"], ["project-1"]));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(instrumentation.recordSkipped).toHaveBeenCalledWith("project_budget_reached", expect.objectContaining({ dseq: "123", address: "akash1owner" }));
      expect(deploymentSettingRepository.releaseFundingClaim).toHaveBeenCalledExactlyOnceWith([{ id: "setting-1", claimedAt: CLAIMED_AT }]);
    });

    it("schedules a chain reconciliation for an undecided deposit", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, reconcileManagedTxJobService } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      managedSignerService.executeDerivedTx.mockRejectedValue(new TxOutcomeUnknownError("tx-hash"));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(reconcileManagedTxJobService.schedule).toHaveBeenCalledWith({
        txHash: "tx-hash",
        owner: "akash1owner",
        claims: [{ id: "setting-1", claimedAt: CLAIMED_AT }]
      });
    });

    it("releases the claim when the balance cannot fund anything", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, cachedBalanceService, instrumentation } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(0, { headroom: 0, minDeposit: MIN_DEPOSIT }));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(instrumentation.recordSkipped).toHaveBeenCalledWith("insufficient_balance", expect.objectContaining({ dseq: "123" }));
      expect(deploymentSettingRepository.releaseFundingClaim).toHaveBeenCalledExactlyOnceWith([{ id: "setting-1", claimedAt: CLAIMED_AT }]);
    });

    it("reports a claim release failure without masking the funding outcome", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, cachedBalanceService, logger } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(0, { headroom: 0, minDeposit: MIN_DEPOSIT }));
      deploymentSettingRepository.releaseFundingClaim.mockRejectedValue(new Error("connection terminated"));

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "INITIAL_FUNDING_CLAIM_RELEASE_FAILED", dseq: "123" }));
    });

    it("preserves the deposit error when logging a claim release failure itself throws", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService, logger } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(createDeploymentSetting());
      managedSignerService.executeDerivedTx.mockRejectedValue(new Error("Bad status on response: 503"));
      deploymentSettingRepository.releaseFundingClaim.mockRejectedValue(new Error("connection terminated"));
      logger.error.mockImplementation(() => {
        throw new Error("logger transport failure");
      });

      await expect(service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" })).rejects.toThrow("Bad status on response: 503");
    });

    it("does not claim when the deployment has no settings row", async () => {
      const { service, drainingDeploymentService, deploymentSettingRepository, managedSignerService } = setup();
      drainingDeploymentService.findLeases.mockResolvedValue([createDrainingDeployment()]);
      drainingDeploymentService.calculateAmountToTargetRunway.mockReturnValue(500000);
      deploymentSettingRepository.findOneOfWallet.mockResolvedValue(undefined);

      await service.fundOnLeaseStarted({ walletId: 1, address: "akash1owner", dseq: "123" });

      expect(deploymentSettingRepository.claimForFunding).not.toHaveBeenCalled();
      expect(managedSignerService.executeDerivedTx).toHaveBeenCalledOnce();
    });
  });

  function createDeploymentSetting(overrides: Partial<DeploymentSettingsOutput> = {}): DeploymentSettingsOutput {
    return {
      id: "setting-1",
      userId: "user-1",
      organizationId: "organization-1",
      projectId: null,
      dseq: "123",
      autoTopUpEnabled: true,
      closed: false,
      failoverEnabled: false,
      lastFundedAt: null,
      runtimeLimitHours: null,
      sdl: null,
      name: null,
      sealedSecrets: null,
      manifestVersion: null,
      templateId: null,
      templateVersionId: null,
      runtimeEndsAt: null,
      runtimeEndingNotifiedFor: null,
      providerUnreachableNotifiedFor: null,
      detectedGpus: null,
      offeredGpus: null,
      closeReason: null,
      closeReasonDetails: null,
      consoleCloseReason: null,
      createdAt: new Date("2026-08-20T00:00:00.000Z").toISOString(),
      updatedAt: new Date("2026-08-20T00:00:00.000Z").toISOString(),
      ...overrides
    };
  }

  function createDrainingDeployment(overrides: Partial<DrainingDeploymentOutput> = {}): DrainingDeploymentOutput {
    return {
      dseq: 123,
      owner: "akash1owner",
      denom: "uakt",
      blockRate: 50,
      predictedClosedHeight: CURRENT_HEIGHT + 100,
      ...overrides
    };
  }

  function setup(input: { accountStatus?: AccountStatus } = {}) {
    const userRepository = mock<UserRepository>({
      findOneBy: vi.fn().mockResolvedValue(createUser({ id: "owner-1", accountStatus: input.accountStatus ?? "active" }))
    });
    const accountStatusGuard = new AccountStatusGuard(userRepository, mock<AccountStatusService>());
    const blockHttpService = mock<BlockHttpService>();
    const drainingDeploymentService = mock<DrainingDeploymentService>();
    const cachedBalanceService = mock<CachedBalanceService>();
    const rpcMessageService = mock<RpcMessageService>();
    const managedSignerService = mock<ManagedSignerService>();
    const userWalletRepository = mock<UserWalletRepository>();
    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    const billingConfig = mockConfigService<BillingConfigService>({ DEPLOYMENT_GRANT_DENOM: "uakt" });
    const deploymentConfig = mockConfigService<DeploymentConfigService>({
      AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: INITIAL_RUNWAY_IN_H,
      AUTO_TOP_UP_DEDUP_COOLDOWN_IN_MIN: DEDUP_COOLDOWN_IN_MIN
    });
    const walletReloadJobService = mock<WalletReloadJobService>();
    const deploymentCloseJobService = mock<DeploymentCloseJobService>();
    const chainErrorService = mock<ChainErrorService>();
    const instrumentation = mock<InitialDeploymentFundingInstrumentationService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger: CreateLogger = () => logger;

    blockHttpService.getCurrentHeight.mockResolvedValue(CURRENT_HEIGHT);
    cachedBalanceService.getFresh.mockResolvedValue(new CachedBalance(1000000, { headroom: 0, minDeposit: MIN_DEPOSIT }));
    userWalletRepository.findById.mockResolvedValue(createUserWallet({ id: 1, address: "akash1owner", userId: "owner-1" }));
    managedSignerService.ensureFeeGrants.mockResolvedValue(100000);
    managedSignerService.executeDerivedTx.mockResolvedValue({ code: 0, hash: "TESTHASH", rawLog: "[]" });
    chainErrorService.isDeploymentClosedError.mockReturnValue(false);
    deploymentSettingRepository.claimForFunding.mockImplementation(async (ids: string[]) => ids.map(id => ({ id, claimedAt: CLAIMED_AT })));
    deploymentSettingRepository.releaseFundingClaim.mockResolvedValue(undefined);
    const reconcileManagedTxJobService = mock<ReconcileManagedTxJobService>();

    const service = new InitialDeploymentFundingService(
      blockHttpService,
      drainingDeploymentService,
      cachedBalanceService,
      rpcMessageService,
      managedSignerService,
      userWalletRepository,
      deploymentSettingRepository,
      billingConfig,
      deploymentConfig,
      walletReloadJobService,
      deploymentCloseJobService,
      reconcileManagedTxJobService,
      chainErrorService,
      instrumentation,
      accountStatusGuard,
      createLogger
    );

    return {
      service,
      blockHttpService,
      drainingDeploymentService,
      cachedBalanceService,
      rpcMessageService,
      managedSignerService,
      userWalletRepository,
      deploymentSettingRepository,
      walletReloadJobService,
      deploymentCloseJobService,
      reconcileManagedTxJobService,
      chainErrorService,
      instrumentation,
      userRepository,
      logger
    };
  }
});
