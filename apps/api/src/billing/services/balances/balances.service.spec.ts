import type { AuthzHttpService, DeploymentHttpService } from "@akashnetwork/http-sdk";
import { addMilliseconds } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BillingConfig } from "@src/billing/providers";
import type { UserWalletInput, UserWalletRepository } from "@src/billing/repositories";
import { BalancesService, MAX_RECENT_BLOCK_WAIT_MS, RECENT_BLOCK_POLL_INTERVAL_MS } from "@src/billing/services/balances/balances.service";
import type { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import type { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import type { StatsService } from "@src/dashboard/services/stats/stats.service";

import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(BalancesService.name, () => {
  describe("refreshUserWalletLimits", () => {
    it("updates both limits and isTrialing when limits changed and endTrial is true", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const limitsUpdate: Partial<UserWalletInput> = { feeAllowance: 300, deploymentAllowance: 400 };
      const { service, userWalletRepository } = setup({ limitsUpdate });

      await service.refreshUserWalletLimits(wallet, { endTrial: true });

      expect(userWalletRepository.updateById).toHaveBeenCalledWith(wallet.id, {
        feeAllowance: 300,
        deploymentAllowance: 400,
        isTrialing: false,
        trialEndedAt: expect.any(Date)
      });
    });

    it("updates isTrialing even when limits are unchanged", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, userWalletRepository } = setup({ limitsUpdate: {} });

      await service.refreshUserWalletLimits(wallet, { endTrial: true });

      expect(userWalletRepository.updateById).toHaveBeenCalledWith(wallet.id, {
        isTrialing: false,
        trialEndedAt: expect.any(Date)
      });
    });

    it("records the moment the trial ends", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, userWalletRepository } = setup({ limitsUpdate: {} });
      const before = Date.now();

      await service.refreshUserWalletLimits(wallet, { endTrial: true });

      const [, update] = userWalletRepository.updateById.mock.calls[0];
      expect(update.trialEndedAt?.getTime()).toBeGreaterThanOrEqual(before);
      expect(update.trialEndedAt?.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it("does not update when limits are unchanged and endTrial is not set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, userWalletRepository } = setup({ limitsUpdate: {} });

      await service.refreshUserWalletLimits(wallet);

      expect(userWalletRepository.updateById).not.toHaveBeenCalled();
    });

    it("updates limits only when limits changed and endTrial is not set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const limitsUpdate: Partial<UserWalletInput> = { feeAllowance: 300, deploymentAllowance: 400 };
      const { service, userWalletRepository } = setup({ limitsUpdate });

      await service.refreshUserWalletLimits(wallet);

      expect(userWalletRepository.updateById).toHaveBeenCalledWith(wallet.id, {
        feeAllowance: 300,
        deploymentAllowance: 400
      });
    });

    it("does not set isTrialing when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service, userWalletRepository } = setup({ limitsUpdate: {} });

      await service.refreshUserWalletLimits(wallet, { endTrial: true });

      expect(userWalletRepository.updateById).not.toHaveBeenCalled();
    });
  });

  describe("getDeploymentBalanceInFiat", () => {
    it("returns deployment limit converted to fiat", async () => {
      const deploymentLimit = 50_000_000;
      const expectedFiat = 50.0;
      const address = "akash1test";
      const { service } = setup({ deploymentLimit, fiatAmount: expectedFiat });

      const result = await service.getDeploymentBalanceInFiat(address);

      expect(result).toBe(expectedFiat);
    });
  });

  describe("retrieveDeploymentLimitAtLatestHeight", () => {
    it("reads the deployment limit pinned to the latest height and returns both", async () => {
      const { service, txManagerService, authzHttpService, blockHttpService } = setup({ denom: "uact" });
      txManagerService.getFundingWalletAddress.mockResolvedValue("akash1funding");
      blockHttpService.getLatestBlock.mockResolvedValue({ height: 1234, time: undefined });
      authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee.mockResolvedValue({
        authorization: {
          "@type": "/akash.escrow.v1.DepositAuthorization",
          spend_limits: [
            { denom: "uakt", amount: "7" },
            { denom: "uact", amount: "5000000" }
          ]
        },
        expiration: ""
      });

      const result = await service.retrieveDeploymentLimitAtLatestHeight({ address: "akash1grantee" });

      expect(authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee).toHaveBeenCalledWith("akash1funding", "akash1grantee", { height: 1234 });
      expect(result).toEqual({ limit: 5_000_000, height: 1234 });
    });

    it("reads a limit of zero when the wallet holds no deposit grant at that height", async () => {
      const { service, authzHttpService, blockHttpService } = setup({ denom: "uact" });
      blockHttpService.getLatestBlock.mockResolvedValue({ height: 1234, time: undefined });
      authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee.mockResolvedValue(undefined);

      expect(await service.retrieveDeploymentLimitAtLatestHeight({ address: "akash1grantee" })).toEqual({ limit: 0, height: 1234 });
    });
  });

  describe("retrieveDeploymentLimitAtLatestHeight after a change that just settled", () => {
    const settledAt = new Date("2026-12-30T12:00:00.000Z");

    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads at the first block later than the change", async () => {
      vi.useFakeTimers();
      const { service, authzHttpService, blockHttpService } = setup({ denom: "uact" });
      blockHttpService.getLatestBlock
        .mockResolvedValueOnce({ height: 10, time: undefined })
        .mockResolvedValueOnce({ height: 11, time: settledAt })
        .mockResolvedValueOnce({ height: 12, time: addMilliseconds(settledAt, 1) });

      const result = service.retrieveDeploymentLimitAtLatestHeight({ address: "akash1grantee" }, { settledAt });
      await vi.advanceTimersByTimeAsync(2 * RECENT_BLOCK_POLL_INTERVAL_MS);

      expect(await result).toEqual({ limit: 0, height: 12 });
      expect(authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee).toHaveBeenCalledTimes(1);
    });

    it("fails without reading when no such block comes in time", async () => {
      vi.useFakeTimers();
      const { service, authzHttpService, blockHttpService } = setup({ denom: "uact" });
      blockHttpService.getLatestBlock.mockResolvedValue({ height: 11, time: settledAt });
      const settled = vi.fn();

      const result = service.retrieveDeploymentLimitAtLatestHeight({ address: "akash1grantee" }, { settledAt }).catch(error => {
        settled();
        return error;
      });
      await vi.advanceTimersByTimeAsync(MAX_RECENT_BLOCK_WAIT_MS - RECENT_BLOCK_POLL_INTERVAL_MS);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(RECENT_BLOCK_POLL_INTERVAL_MS);

      expect(await result).toMatchObject({ status: 503, message: "The chain has not produced a recent enough block to read the allowance from" });
      expect(authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee).not.toHaveBeenCalled();
    });
  });

  describe("toFiatAmount", () => {
    it("converts uakt amount using market price", async () => {
      const { service, statsService } = setup({ denom: "uakt" });
      statsService.convertToFiatAmount.mockResolvedValue(25.5);

      const result = await service.toFiatAmount(25_500_000);

      expect(statsService.convertToFiatAmount).toHaveBeenCalledWith(25.5, "akt");
      expect(result).toBe(25.5);
    });

    it("throws on unknown denom", async () => {
      const { service, statsService } = setup({ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1" });
      statsService.convertToFiatAmount.mockResolvedValue(10.0);

      await expect(service.toFiatAmount(10_000_000)).rejects.toThrow(
        `Unsupported deployment grant denom: ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1`
      );
    });

    it("returns 1:1 rate for uact denom", async () => {
      const { service, statsService } = setup({ denom: "uact" });

      const result = await service.toFiatAmount(25_500_000);

      expect(statsService.convertToFiatAmount).not.toHaveBeenCalled();
      expect(result).toBe(25.5);
    });
  });

  function setup(input?: { limitsUpdate?: Partial<UserWalletInput>; deploymentLimit?: number; fiatAmount?: number; denom?: string }) {
    const billingConfig = mock<BillingConfig>();
    billingConfig.DEPLOYMENT_GRANT_DENOM = (input?.denom ?? "uakt") as "uakt" | "uact";
    const userWalletRepository = mock<UserWalletRepository>();
    const txManagerService = mock<TxManagerService>();
    const authzHttpService = mock<AuthzHttpService>();
    const deploymentHttpService = mock<DeploymentHttpService>();
    const statsService = mock<StatsService>();

    const blockHttpService = mock<BlockHttpService>();

    const service = new BalancesService(
      billingConfig,
      userWalletRepository,
      txManagerService,
      authzHttpService,
      deploymentHttpService,
      statsService,
      blockHttpService
    );

    vi.spyOn(service, "getFreshLimitsUpdate").mockResolvedValue(input?.limitsUpdate ?? {});

    if (input?.deploymentLimit !== undefined) {
      vi.spyOn(service, "retrieveDeploymentLimit").mockResolvedValue(input.deploymentLimit);
    }

    if (input?.fiatAmount !== undefined) {
      vi.spyOn(service, "toFiatAmount").mockResolvedValue(input.fiatAmount);
    }

    return { service, userWalletRepository, statsService, txManagerService, authzHttpService, blockHttpService };
  }
});
