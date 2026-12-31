import { faker } from "@faker-js/faker";
import { addMilliseconds, millisecondsInHour, millisecondsInMinute } from "date-fns";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { WalletBalanceReloadCheck } from "@src/billing/events/wallet-balance-reload-check";
import { usdToCents } from "@src/billing/lib/currency/currency";
import type { UserWalletOutput, WalletSettingRepository } from "@src/billing/repositories";
import type { AutoReloadPauseService } from "@src/billing/services/auto-reload-pause/auto-reload-pause.service";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { PaymentMethodService } from "@src/billing/services/payment-method/payment-method.service";
import type { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import type { WalletReloadJobService } from "@src/billing/services/wallet-reload-job/wallet-reload-job.service";
import type { JobMeta } from "@src/core";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { DrainingDeploymentService } from "@src/deployment/services/draining-deployment/draining-deployment.service";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { AccountStatus } from "@src/user/lib/account-status/account-status";
import type { UserRepository } from "@src/user/repositories";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import type { JobPayload } from "../../../core";
import { WalletBalanceReloadCheckHandler } from "./wallet-balance-reload-check.handler";
import type { WalletBalanceReloadCheckInstrumentationService } from "./wallet-balance-reload-check-instrumentation.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createOrganization } from "@test/seeders/organization.seeder";
import { generateMergedPaymentMethod as generatePaymentMethod } from "@test/seeders/payment-method.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";
import { generateWalletSetting } from "@test/seeders/wallet-setting.seeder";

describe(WalletBalanceReloadCheckHandler.name, () => {
  describe("handle", () => {
    it("triggers reload when balance is below 25% of cost", async () => {
      // Given: balance = $10, costUntilTargetDate = $50
      // Expected: 25% threshold = $12.50, balance ($10) < threshold → reload
      // Expected: reload amount = max($50 - $10, $20) = $40
      // Expected: calculates cost for 7 days, schedules next check in 1 day
      const balance = 10.0;
      const costUntilTargetDateInDenom = 50_000_000; // 50 USD in udenom
      const costUntilTargetDateInFiat = 50.0;
      const expectedReloadAmount = 40.0; // max(50 - 10, 20) = 40

      const { handler, drainingDeploymentService, stripeTransactionService, instrumentationService, walletReloadJobService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom: costUntilTargetDateInDenom,
        weeklyCostInFiat: costUntilTargetDateInFiat
      });

      await handler.handle(job, jobMeta);

      // Verify calculateAllDeploymentCostUntilDate is called with 7 days
      const millisecondsInDay = 24 * millisecondsInHour;
      const expectedReloadDate = addMilliseconds(new Date(), 7 * millisecondsInDay);
      expect(drainingDeploymentService.calculateAllDeploymentCostUntilDate).toHaveBeenCalledWith(expect.any(String), expect.any(Date));
      const calculateCall = drainingDeploymentService.calculateAllDeploymentCostUntilDate.mock.calls[0];
      const reloadTargetDate = calculateCall[1] as Date;
      expect(reloadTargetDate.getTime()).toBeCloseTo(expectedReloadDate.getTime(), -3);

      // Verify next check is scheduled for 1 day
      const expectedNextCheckDate = addMilliseconds(new Date(), millisecondsInDay);
      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expect.any(String),
          userId: expect.any(String)
        }),
        expect.objectContaining({
          startAfter: expect.any(String),
          withCleanup: true
        })
      );
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedNextCheckDate.getTime(), -3);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith({
        userId: expect.any(String),
        customer: expect.any(String),
        payment_method: expect.any(String),
        amount: expectedReloadAmount,
        confirm: true,
        offSession: true,
        metadata: { auto_recharge: "true" },
        idempotencyKey: `${WalletBalanceReloadCheck.name}.${jobMeta.id}`,
        onAmountMismatch: "tolerate"
      });
      expect(instrumentationService.recordReloadTriggered).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "prediction",
          amount: expectedReloadAmount,
          projectedCost: costUntilTargetDateInFiat,
          logContext: expect.objectContaining({
            walletAddress: expect.any(String),
            balance,
            costUntilTargetDateInFiat
          })
        })
      );
    });

    it("covers only the initial escrow runway when a deployment triggered the check", async () => {
      const { handler, drainingDeploymentService, job, jobMeta } = setup({ triggeredByDeployment: true, autoTopUpInitialRunwayInHours: 4 });

      await handler.handle(job, jobMeta);

      const expectedTargetDate = addMilliseconds(new Date(), 4 * millisecondsInHour);
      const reloadTargetDate = drainingDeploymentService.calculateAllDeploymentCostUntilDate.mock.calls[0][1];
      expect(reloadTargetDate.getTime()).toBeCloseTo(expectedTargetDate.getTime(), -3);
    });

    it("triggers reload with minimum amount when needed amount is below minimum", async () => {
      // Given: balance = $4, costUntilTargetDate = $20
      // Expected: 25% threshold = $5, balance ($4) < threshold → reload
      // Expected: reload amount = max($20 - $4, $20) = $20 (minimum)
      const balance = 4.0;
      const costUntilTargetDateInDenom = 20_000_000; // 20 USD in udenom
      const costUntilTargetDateInFiat = 20.0;
      const expectedReloadAmount = 20.0; // max(20 - 4, 20) = 20

      const { handler, stripeTransactionService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom: costUntilTargetDateInDenom,
        weeklyCostInFiat: costUntilTargetDateInFiat
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith({
        userId: expect.any(String),
        customer: expect.any(String),
        payment_method: expect.any(String),
        amount: expectedReloadAmount,
        confirm: true,
        offSession: true,
        metadata: { auto_recharge: "true" },
        idempotencyKey: `${WalletBalanceReloadCheck.name}.${jobMeta.id}`,
        onAmountMismatch: "tolerate"
      });
    });

    it("does not trigger reload when balance equals 25% of cost", async () => {
      // Given: balance = $12.50, costUntilTargetDate = $50
      // Expected: 25% threshold = $12.50, balance ($12.50) >= threshold → no reload
      const balance = 12.5;
      const costUntilTargetDateInDenom = 50_000_000;
      const costUntilTargetDateInFiat = 50.0;

      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom: costUntilTargetDateInDenom,
        weeklyCostInFiat: costUntilTargetDateInFiat
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: "sufficient_balance",
          projectedCost: costUntilTargetDateInFiat,
          logContext: expect.objectContaining({
            walletAddress: expect.any(String),
            balance,
            costUntilTargetDateInFiat
          })
        })
      );
    });

    it("does not trigger reload when balance is above 25% of cost", async () => {
      // Given: balance = $50, costUntilTargetDate = $50
      // Expected: 25% threshold = $12.50, balance ($50) >= threshold → no reload
      const balance = 50.0;
      const costUntilTargetDateInDenom = 50_000_000;
      const costUntilTargetDateInFiat = 50.0;

      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom: costUntilTargetDateInDenom,
        weeklyCostInFiat: costUntilTargetDateInFiat
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: "sufficient_balance",
          projectedCost: costUntilTargetDateInFiat,
          logContext: expect.objectContaining({
            walletAddress: expect.any(String),
            balance,
            costUntilTargetDateInFiat
          })
        })
      );
    });

    it("skips reload when the projected cost is zero", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance: 10.0,
        weeklyCostInDenom: 0,
        weeklyCostInFiat: 0
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(expect.objectContaining({ reason: "zero_cost" }));
    });

    it("schedules next check", async () => {
      const balance = 50.0;
      const weeklyCostInDenom = 50_000_000;
      const weeklyCostInFiat = 50.0;

      const { handler, walletReloadJobService, walletSetting, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom,
        weeklyCostInFiat
      });

      await handler.handle(job, jobMeta);

      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          id: walletSetting.id,
          userId: job.userId
        }),
        expect.objectContaining({
          startAfter: expect.any(String),
          withCleanup: true
        })
      );
    });

    it("claims the charge window with the configured cooldown before charging", async () => {
      const { handler, walletSettingRepository, stripeTransactionService, walletSetting, job, jobMeta } = setup({
        balance: 10.0,
        weeklyCostInDenom: 50_000_000,
        weeklyCostInFiat: 50.0,
        chargeCooldownMinutes: 30
      });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.claimForCharge).toHaveBeenCalledWith(walletSetting.id, 30);
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 40 }));
    });

    it("skips without charging when another charge happened within the cooldown", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance: 10.0,
        weeklyCostInDenom: 50_000_000,
        weeklyCostInFiat: 50.0,
        chargeClaimWon: false
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "prediction",
          reason: "charge_rate_limited",
          projectedCost: 50,
          logContext: expect.objectContaining({ balance: 10, nextCheckAt: expect.any(Date) })
        })
      );
    });

    it("defers the next check to the window reopen when rate limited", async () => {
      const cooldownMinutes = 60;
      const { handler, walletReloadJobService, job, jobMeta } = setup({
        balance: 10.0,
        weeklyCostInDenom: 50_000_000,
        weeklyCostInFiat: 50.0,
        chargeClaimWon: false,
        secondsUntilWindowReopen: cooldownMinutes * 60,
        chargeCooldownMinutes: cooldownMinutes
      });

      await handler.handle(job, jobMeta);

      const expectedReopenDate = addMilliseconds(new Date(), (cooldownMinutes + 1) * millisecondsInMinute);
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      expect(scheduleCall[1]).toEqual(expect.objectContaining({ withCleanup: true }));
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedReopenDate.getTime(), -3);
    });

    it("defers the retry after a failed charge instead of charging again", async () => {
      const error = new Error("Your card was declined");
      const { handler, walletSettingRepository, stripeTransactionService, walletReloadJobService, job, jobMeta } = setup({
        balance: 10.0,
        weeklyCostInDenom: 50_000_000,
        weeklyCostInFiat: 50.0
      });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      walletSettingRepository.claimForCharge.mockResolvedValue({ won: false, secondsUntilWindowReopen: 3540 });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledTimes(1);
      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledTimes(1);
    });

    it("records reload failure and throws when payment intent fails", async () => {
      const balance = 10.0;
      const costUntilTargetDateInDenom = 50_000_000;
      const costUntilTargetDateInFiat = 50.0;
      const error = new Error("Payment failed");

      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom: costUntilTargetDateInDenom,
        weeklyCostInFiat: costUntilTargetDateInFiat
      });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(instrumentationService.recordReloadFailed).toHaveBeenCalledWith({
        mode: "prediction",
        triggeredByDeployment: false,
        error,
        logContext: expect.objectContaining({
          walletAddress: expect.any(String),
          balance,
          costUntilTargetDateInFiat
        })
      });
    });

    it("logs error and throws when scheduling next check fails", async () => {
      const balance = 50.0;
      const weeklyCostInDenom = 50_000_000;
      const weeklyCostInFiat = 50.0;
      const error = new Error("Failed to schedule");

      const { handler, walletReloadJobService, instrumentationService, job, jobMeta } = setup({
        balance,
        weeklyCostInDenom,
        weeklyCostInFiat
      });
      walletReloadJobService.scheduleForWalletSetting.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(instrumentationService.recordSchedulingError).toHaveBeenCalledWith(expect.any(String), error);
    });

    it("logs validation error when wallet setting not found", async () => {
      const { handler, walletSettingRepository, instrumentationService, job, jobMeta } = setup({
        walletSettingNotFound: true
      });

      await handler.handle(job, jobMeta);

      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "WALLET_SETTING_NOT_FOUND",
        {
          event: "WALLET_SETTING_NOT_FOUND",
          message: "Wallet setting not found. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
      expect(walletSettingRepository.findInternalWithRelations).toHaveBeenCalledWith({ userId: job.userId });
    });

    it("never charges a card to refill a reservation's wallet, even with auto reload on", async () => {
      const { handler, instrumentationService, stripeTransactionService, paymentMethodService, job, jobMeta } = setup({
        reservationId: faker.string.uuid()
      });

      await handler.handle(job, jobMeta);

      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "RESERVATION_WALLET",
        {
          event: "RESERVATION_WALLET",
          message: "A reservation's wallet is funded by its reservation, never by a card. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
      expect(paymentMethodService.getDefaultPaymentMethod).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("logs validation error when auto reload is disabled", async () => {
      const { handler, walletSettingRepository, instrumentationService, job, jobMeta } = setup({
        autoReloadEnabled: false
      });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.findInternalWithRelations).toHaveBeenCalledWith({ userId: job.userId });
      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "AUTO_RELOAD_DISABLED",
        {
          event: "AUTO_RELOAD_DISABLED",
          message: "Auto reload disabled. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
    });

    it("logs validation error when wallet is not initialized", async () => {
      const { handler, walletSettingRepository, instrumentationService, job, jobMeta } = setup({
        wallet: createUserWallet({ address: null })
      });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.findInternalWithRelations).toHaveBeenCalledWith({ userId: job.userId });
      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "WALLET_NOT_INITIALIZED",
        {
          event: "WALLET_NOT_INITIALIZED",
          message: "Wallet not initialized. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
    });

    it("logs validation error when user stripe customer ID is not set", async () => {
      const userWithoutStripe = createUser();
      const userWithNullStripe = { ...userWithoutStripe, stripeCustomerId: null };
      const { handler, walletSettingRepository, instrumentationService, job, jobMeta } = setup({
        user: userWithNullStripe
      });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.findInternalWithRelations).toHaveBeenCalledWith({ userId: job.userId });
      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "USER_STRIPE_CUSTOMER_ID_NOT_SET",
        {
          event: "USER_STRIPE_CUSTOMER_ID_NOT_SET",
          message: "User stripe customer ID not set. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
    });

    it("logs validation error when default payment method cannot be retrieved", async () => {
      const balance = 15.0;

      const { handler, instrumentationService, paymentMethodService, job, jobMeta } = setup({
        balance
      });
      paymentMethodService.getDefaultPaymentMethod.mockResolvedValue(undefined);

      await handler.handle(job, jobMeta);

      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "DEFAULT_PAYMENT_METHOD_NOT_FOUND",
        {
          event: "DEFAULT_PAYMENT_METHOD_NOT_FOUND",
          message: "Default payment method not found"
        },
        { userId: job.userId }
      );
    });
  });

  describe("when the wallet setting is in threshold mode", () => {
    it("charges the configured amount when balance is at or below the threshold", async () => {
      const { handler, stripeTransactionService, drainingDeploymentService, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith({
        userId: expect.any(String),
        customer: expect.any(String),
        payment_method: expect.any(String),
        amount: 100,
        confirm: true,
        offSession: true,
        metadata: { auto_recharge: "true" },
        idempotencyKey: `${WalletBalanceReloadCheck.name}.${jobMeta.id}`,
        onAmountMismatch: "tolerate"
      });
      expect(drainingDeploymentService.calculateAllDeploymentCostUntilDate).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadTriggered).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "threshold",
          amount: 100,
          logContext: expect.objectContaining({ balance: 10, threshold: 20, reloadAmount: 100 })
        })
      );
    });

    it("charges when balance equals the threshold", async () => {
      const { handler, stripeTransactionService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 20,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    });

    it("skips when balance is above the threshold", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 20.01,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "threshold",
          reason: "sufficient_balance",
          logContext: expect.objectContaining({ balance: 20.01, threshold: 20 })
        })
      );
    });

    it("skips the reload when there are no active deployments", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 0,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        activeDeploymentCount: 0
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: "no_active_deployments",
          logContext: expect.objectContaining({ balance: 0, threshold: 20 })
        })
      );
    });

    it("charges on a deployment-triggered check without consulting the active-deployment count", async () => {
      const { handler, stripeTransactionService, deploymentRepository, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 0,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        activeDeploymentCount: 0,
        triggeredByDeployment: true
      });

      await handler.handle(job, jobMeta);

      expect(deploymentRepository.countActiveByOwner).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
      expect(instrumentationService.recordReloadTriggered).toHaveBeenCalledWith(expect.objectContaining({ triggeredByDeployment: true }));
    });

    it("charges when at or below the threshold and there is at least one active deployment", async () => {
      const { handler, stripeTransactionService, deploymentRepository, instrumentationService, wallet, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        activeDeploymentCount: 2
      });

      await handler.handle(job, jobMeta);

      expect(deploymentRepository.countActiveByOwner).toHaveBeenCalledWith(wallet.address);
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
      expect(instrumentationService.recordReloadTriggered).toHaveBeenCalledWith(expect.objectContaining({ triggeredByDeployment: false }));
    });

    it("clamps the charge to the $25 minimum when the stored amount is below it", async () => {
      const { handler, stripeTransactionService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 5,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 15
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 25 }));
    });

    it("records the failure and rethrows when the payment intent fails", async () => {
      const error = new Error("Payment failed");
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100
      });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(instrumentationService.recordReloadFailed).toHaveBeenCalledWith({
        mode: "threshold",
        triggeredByDeployment: false,
        error,
        logContext: expect.objectContaining({ walletAddress: expect.any(String), balance: 10, threshold: 20, reloadAmount: 100 })
      });
    });

    it("claims the charge window with the configured cooldown before charging", async () => {
      const { handler, walletSettingRepository, stripeTransactionService, walletSetting, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeCooldownMinutes: 30
      });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.claimForCharge).toHaveBeenCalledWith(walletSetting.id, 30);
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ amount: 100 }));
    });

    it("skips without charging when another charge happened within the cooldown", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeClaimWon: false
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "threshold",
          reason: "charge_rate_limited",
          logContext: expect.objectContaining({ balance: 10, threshold: 20, nextCheckAt: expect.any(Date) })
        })
      );
    });

    it("defers the next check to the window reopen when rate limited", async () => {
      const cooldownMinutes = 60;
      const { handler, walletReloadJobService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeClaimWon: false,
        secondsUntilWindowReopen: cooldownMinutes * 60,
        chargeCooldownMinutes: cooldownMinutes
      });

      await handler.handle(job, jobMeta);

      const expectedReopenDate = addMilliseconds(new Date(), (cooldownMinutes + 1) * millisecondsInMinute);
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      expect(scheduleCall[1]).toEqual(expect.objectContaining({ withCleanup: true }));
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedReopenDate.getTime(), -3);
    });

    it("waits out only the cooldown still owed when the claim is lost late in the window", async () => {
      const { handler, walletReloadJobService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeClaimWon: false,
        secondsUntilWindowReopen: 60,
        chargeCooldownMinutes: 60
      });

      await handler.handle(job, jobMeta);

      const expectedReopenDate = addMilliseconds(new Date(), 2 * millisecondsInMinute);
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedReopenDate.getTime(), -3);
    });

    it("defers by the buffer alone when no cooldown is still owed", async () => {
      const { handler, walletReloadJobService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeClaimWon: false,
        secondsUntilWindowReopen: 0,
        chargeCooldownMinutes: 60
      });

      await handler.handle(job, jobMeta);

      const expectedReopenDate = addMilliseconds(new Date(), millisecondsInMinute);
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedReopenDate.getTime(), -3);
    });

    it("keeps the daily next check when the cooldown reopens later than it", async () => {
      const { handler, walletReloadJobService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100,
        chargeClaimWon: false,
        secondsUntilWindowReopen: 48 * 60 * 60,
        chargeCooldownMinutes: 48 * 60
      });

      await handler.handle(job, jobMeta);

      const expectedNextCheckDate = addMilliseconds(new Date(), 24 * millisecondsInHour);
      const scheduleCall = walletReloadJobService.scheduleForWalletSetting.mock.calls[0];
      const scheduledDate = new Date(scheduleCall[1]?.startAfter as string);
      expect(scheduledDate.getTime()).toBeCloseTo(expectedNextCheckDate.getTime(), -3);
    });

    it("defers the retry after a failed charge instead of charging again", async () => {
      const error = new Error("Your card was declined");
      const { handler, walletSettingRepository, stripeTransactionService, walletReloadJobService, job, jobMeta } = setup({
        autoReloadMode: "threshold",
        balance: 10,
        autoReloadThresholdUsd: 20,
        autoReloadAmountUsd: 100
      });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      walletSettingRepository.claimForCharge.mockResolvedValue({ won: false, secondsUntilWindowReopen: 3540 });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledTimes(1);
      expect(walletReloadJobService.scheduleForWalletSetting).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a charge is declined", () => {
    it("counts the decline against the pause limit", async () => {
      const error = declinedCardError("generic_decline");
      const { handler, autoReloadPauseService, stripeTransactionService, claim, job, jobMeta } = setup({ balance: 10.0 });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(autoReloadPauseService.recordDecline).toHaveBeenCalledWith({
        claim,
        payer: expect.objectContaining({ user: expect.objectContaining({ id: job.userId }) }),
        target: { userId: job.userId },
        decline: { declineCode: "generic_decline", isTerminal: false }
      });
    });

    it("marks a lost or stolen card as terminal so it is never charged again", async () => {
      const { handler, autoReloadPauseService, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0 });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(declinedCardError("stolen_card"));

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(autoReloadPauseService.recordDecline).toHaveBeenCalledWith(expect.objectContaining({ decline: { declineCode: "stolen_card", isTerminal: true } }));
    });

    it("labels the failure metric with the decline code", async () => {
      const { handler, instrumentationService, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0 });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(declinedCardError("insufficient_funds"));

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(instrumentationService.recordReloadFailed).toHaveBeenCalledWith(expect.objectContaining({ declineCode: "insufficient_funds" }));
    });

    it("keeps the payment error when the decline cannot be recorded", async () => {
      const error = declinedCardError("generic_decline");
      const { handler, autoReloadPauseService, instrumentationService, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0 });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);
      const recordingError = new Error("connection terminated");
      autoReloadPauseService.recordDecline.mockRejectedValue(recordingError);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(instrumentationService.recordDeclineRecordingError).toHaveBeenCalledWith(job.userId, recordingError);
    });

    it("leaves a Stripe outage out of the pause limit", async () => {
      const error = new Error("Stripe is temporarily unavailable");
      const { handler, autoReloadPauseService, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0 });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(error);

      await expect(handler.handle(job, jobMeta)).rejects.toThrow(error);

      expect(autoReloadPauseService.recordDecline).not.toHaveBeenCalled();
    });

    it("spaces the next attempt out by the cooldown owed for the declines so far", async () => {
      const { handler, walletSettingRepository, autoReloadPauseService, walletSetting, job, jobMeta } = setup({
        balance: 10.0,
        autoReloadFailureCount: 3,
        chargeCooldownMinutes: 240
      });

      await handler.handle(job, jobMeta);

      expect(autoReloadPauseService.calculateChargeCooldownMinutes).toHaveBeenCalledWith(3);
      expect(walletSettingRepository.claimForCharge).toHaveBeenCalledWith(walletSetting.id, 240);
    });
  });

  describe("when the wallet is paused after repeated declines", () => {
    it("skips the check without charging", async () => {
      const { handler, walletSettingRepository, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance: 10.0,
        autoReloadPausedAt: new Date()
      });

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(walletSettingRepository.claimForCharge).not.toHaveBeenCalled();
      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "AUTO_RELOAD_PAUSED",
        {
          event: "AUTO_RELOAD_PAUSED",
          message: "Auto reload paused after repeated card declines. Skipping wallet balance reload check."
        },
        { userId: job.userId }
      );
    });

    it("stops rescheduling the check", async () => {
      const { handler, walletReloadJobService, job, jobMeta } = setup({ balance: 10.0, autoReloadPausedAt: new Date() });

      await handler.handle(job, jobMeta);

      expect(walletReloadJobService.scheduleForWalletSetting).not.toHaveBeenCalled();
    });

    it("reports the job as completed rather than failed", async () => {
      const { handler, instrumentationService, job, jobMeta } = setup({ balance: 10.0, autoReloadPausedAt: new Date() });

      await handler.handle(job, jobMeta);

      expect(instrumentationService.recordJobExecution).toHaveBeenCalledWith(expect.any(Number), true, { userId: job.userId });
    });
  });

  describe("for a team's wallet", () => {
    it("charges the team's customer for the team, keyed by the wallet the job names", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, walletSettingRepository, stripeTransactionService, paymentMethodService, organizationRepository, jobMeta } = setup({
        balance: 10.0,
        wallet,
        team
      });
      const job: JobPayload<WalletBalanceReloadCheck> = { walletId: wallet.id, version: 1 };

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.findInternalWithRelations).toHaveBeenCalledWith({ walletId: wallet.id });
      expect(organizationRepository.findById).toHaveBeenCalledWith(team.id);
      expect(paymentMethodService.getDefaultPaymentMethod).toHaveBeenCalledWith(
        expect.objectContaining({ team, stripeCustomerId: "cus_team" }),
        expect.anything()
      );
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: team.id, customer: "cus_team", idempotencyKey: `${WalletBalanceReloadCheck.name}.${jobMeta.id}` })
      );
    });

    it("hands a declined team charge to the pause rules with the team as payer and its wallet as target", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, stripeTransactionService, autoReloadPauseService, jobMeta } = setup({ balance: 10.0, wallet, team });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(declinedCardError("generic_decline"));

      const job: JobPayload<WalletBalanceReloadCheck> = { walletId: wallet.id, version: 1 };

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(autoReloadPauseService.recordDecline).toHaveBeenCalledWith(
        expect.objectContaining({ payer: expect.objectContaining({ team }), target: { walletId: wallet.id } })
      );
    });

    it("keeps charging the team once the member who saved its auto reload has deleted their account, for no member", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, stripeTransactionService, paymentMethodService, jobMeta } = setup({ balance: 10.0, wallet, team, settingMemberDeleted: true });

      await handler.handle({ walletId: wallet.id, version: 1 }, jobMeta);

      expect(paymentMethodService.getDefaultPaymentMethod).toHaveBeenCalledWith(expect.objectContaining({ user: null, team }), expect.anything());
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, organizationId: team.id, customer: "cus_team" })
      );
    });

    it("records a decline of such a team with no member, and reports a failed recording without one", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, stripeTransactionService, autoReloadPauseService, instrumentationService, jobMeta } = setup({
        balance: 10.0,
        wallet,
        team,
        settingMemberDeleted: true
      });
      stripeTransactionService.createPaymentIntent.mockRejectedValue(declinedCardError("generic_decline"));
      const recordingError = new Error("connection terminated");
      autoReloadPauseService.recordDecline.mockRejectedValue(recordingError);

      await expect(handler.handle({ walletId: wallet.id, version: 1 }, jobMeta)).rejects.toThrow();

      expect(autoReloadPauseService.recordDecline).toHaveBeenCalledWith(expect.objectContaining({ payer: expect.objectContaining({ user: null, team }) }));
      expect(instrumentationService.recordDeclineRecordingError).toHaveBeenCalledWith(undefined, recordingError);
    });

    it("skips a user's own wallet whose setting names no user", async () => {
      const { handler, stripeTransactionService, instrumentationService, job, jobMeta } = setup({ balance: 10.0, settingMemberDeleted: true });

      await handler.handle(job, jobMeta);

      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "WALLET_SETTING_USER_NOT_FOUND",
        { event: "WALLET_SETTING_USER_NOT_FOUND", message: "Wallet setting user not found. Skipping wallet balance reload check." },
        { userId: job.userId }
      );
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });
  });

  describe("when the wallet owner's account is not active", () => {
    it.each(["suspended", "terminated"] as const)("does not charge a personal wallet whose user is %s", async accountStatus => {
      const { handler, userRepository, stripeTransactionService, instrumentationService, wallet, job, jobMeta } = setup({
        balance: 10.0,
        accountStatuses: [accountStatus]
      });

      await handler.handle(job, jobMeta);

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ id: wallet.userId });
      expect(instrumentationService.recordValidationError).toHaveBeenCalledWith(
        "ACCOUNT_NOT_ACTIVE",
        { event: "ACCOUNT_NOT_ACTIVE", message: "Account suspended or terminated. Skipping wallet balance reload check." },
        { userId: job.userId }
      );
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("re-check before charging stops when the user became suspended", async () => {
      const { handler, userRepository, stripeTransactionService, instrumentationService, job, jobMeta } = setup({
        balance: 10.0,
        accountStatuses: ["active", "suspended"]
      });

      await handler.handle(job, jobMeta);

      expect(userRepository.findOneBy).toHaveBeenCalledTimes(2);
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_longer_chargeable" }));
    });

    it("charges a personal wallet whose user stays active", async () => {
      const { handler, userRepository, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0, accountStatuses: ["active", "active"] });

      await handler.handle(job, jobMeta);

      expect(userRepository.findOneBy).toHaveBeenCalledTimes(2);
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalled();
    });

    it("charges a team wallet whatever the status of the member who saved its auto reload", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, userRepository, stripeTransactionService, jobMeta } = setup({
        balance: 10.0,
        wallet,
        team,
        accountStatuses: ["suspended", "suspended"]
      });

      await handler.handle({ walletId: wallet.id, version: 1 }, jobMeta);

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalled();
    });
  });

  describe("when auto reload is turned off or the team deleted after the check read them", () => {
    it("charges nothing once auto reload was turned off", async () => {
      const { handler, walletSettingRepository, walletSetting, stripeTransactionService, instrumentationService, job, jobMeta } = setup({ balance: 10.0 });
      walletSettingRepository.findById.mockResolvedValue({ ...walletSetting, autoReloadEnabled: false });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.findById).toHaveBeenCalledWith(walletSetting.id);
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_longer_chargeable" }));
    });

    it("charges nothing once the wallet's setting is gone", async () => {
      const { handler, walletSettingRepository, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0 });
      walletSettingRepository.findById.mockResolvedValue(undefined);

      await handler.handle(job, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("charges nothing once the team was deleted", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, organizationRepository, stripeTransactionService, instrumentationService, jobMeta } = setup({ balance: 10.0, wallet, team });
      organizationRepository.findById.mockResolvedValueOnce(team).mockResolvedValue({ ...team, deletedAt: new Date() });

      await handler.handle({ walletId: wallet.id, version: 1 }, jobMeta);

      expect(organizationRepository.findById).toHaveBeenLastCalledWith(team.id);
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadSkipped).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_longer_chargeable" }));
    });

    it("charges nothing once the team is gone", async () => {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const wallet = createOrganizationWallet({ organizationId: team.id });
      const { handler, organizationRepository, stripeTransactionService, jobMeta } = setup({ balance: 10.0, wallet, team });
      organizationRepository.findById.mockResolvedValueOnce(team).mockResolvedValue(undefined);

      await handler.handle({ walletId: wallet.id, version: 1 }, jobMeta);

      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });
  });

  describe("when a charge goes through", () => {
    it("clears the declines the card had accumulated", async () => {
      const { handler, walletSettingRepository, walletSetting, job, jobMeta } = setup({ balance: 10.0, autoReloadFailureCount: 2 });

      await handler.handle(job, jobMeta);

      expect(walletSettingRepository.resetChargeFailures).toHaveBeenCalledWith(walletSetting.id);
    });
  });

  describe("when the card asks for authentication nobody is present to give", () => {
    it("cancels the stalled intent so it does not linger as Incomplete", async () => {
      const { handler, stripeTransactionService, job, jobMeta } = setup({ balance: 10.0, chargeRequiresAction: true });

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(stripeTransactionService.cancelUnauthenticatedPaymentIntent).toHaveBeenCalledWith("pi_requires_action");
    });

    it("records a terminal authentication decline so the wallet pauses instead of retrying every cooldown", async () => {
      const { handler, autoReloadPauseService, claim, job, jobMeta } = setup({ balance: 10.0, chargeRequiresAction: true });

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(autoReloadPauseService.recordDecline).toHaveBeenCalledWith({
        claim,
        payer: expect.objectContaining({ user: expect.objectContaining({ id: job.userId }) }),
        target: { userId: job.userId },
        decline: { declineCode: "authentication_required", isTerminal: true }
      });
    });

    it("reports the charge as failed rather than triggered", async () => {
      const { handler, instrumentationService, walletSettingRepository, job, jobMeta } = setup({ balance: 10.0, chargeRequiresAction: true });

      await expect(handler.handle(job, jobMeta)).rejects.toThrow();

      expect(instrumentationService.recordReloadTriggered).not.toHaveBeenCalled();
      expect(instrumentationService.recordReloadFailed).toHaveBeenCalledWith(expect.objectContaining({ declineCode: "authentication_required" }));
      expect(walletSettingRepository.resetChargeFailures).not.toHaveBeenCalled();
    });
  });

  it("declares no permissions for its execution", () => {
    const { handler } = setup();

    expect(handler.requiresPermission()).toEqual([]);
  });

  function declinedCardError(declineCode: string) {
    return new Stripe.errors.StripeCardError({
      type: "card_error",
      code: "card_declined",
      decline_code: declineCode,
      message: "Your card was declined"
    });
  }

  function setup(input?: {
    balance?: number;
    weeklyCostInDenom?: number;
    weeklyCostInFiat?: number;
    jobId?: string | null;
    walletSettingNotFound?: boolean;
    autoReloadEnabled?: boolean;
    autoReloadThresholdUsd?: number;
    autoReloadAmountUsd?: number;
    autoReloadMode?: "prediction" | "threshold";
    activeDeploymentCount?: number;
    triggeredByDeployment?: boolean;
    autoTopUpInitialRunwayInHours?: number;
    chargeClaimWon?: boolean;
    chargeRequiresAction?: boolean;
    secondsUntilWindowReopen?: number;
    chargeCooldownMinutes?: number;
    autoReloadFailureCount?: number;
    autoReloadPausedAt?: Date;
    user?: ReturnType<typeof createUser>;
    team?: OrganizationOutput;
    wallet?: UserWalletOutput;
    settingMemberDeleted?: boolean;
    reservationId?: string;
    accountStatuses?: AccountStatus[];
  }) {
    const user = input?.user ?? createUser();
    const userWithStripe =
      input?.user && input.user.stripeCustomerId === null
        ? user
        : input?.user && input.user.stripeCustomerId
          ? user
          : user.stripeCustomerId
            ? user
            : { ...user, stripeCustomerId: faker.string.uuid() };
    const wallet = input?.wallet ?? createUserWallet({ userId: user.id });
    const walletSetting = generateWalletSetting({
      userId: user.id,
      walletId: wallet.id,
      autoReloadEnabled: input?.autoReloadEnabled ?? true,
      autoReloadMode: input?.autoReloadMode ?? "prediction",
      autoReloadFailureCount: input?.autoReloadFailureCount ?? 0,
      autoReloadPausedAt: input?.autoReloadPausedAt ?? null,
      ...(input?.autoReloadThresholdUsd !== undefined && { autoReloadThreshold: usdToCents(input.autoReloadThresholdUsd) }),
      ...(input?.autoReloadAmountUsd !== undefined && { autoReloadAmount: usdToCents(input.autoReloadAmountUsd) })
    });
    const walletSettingWithWallet = {
      ...walletSetting,
      userId: input?.settingMemberDeleted ? null : walletSetting.userId,
      wallet: {
        address: wallet.address!,
        userId: wallet.userId,
        organizationId: wallet.organizationId,
        reservationId: input?.reservationId ?? null
      },
      user: input?.settingMemberDeleted ? null : userWithStripe
    };
    const job: JobPayload<WalletBalanceReloadCheck> & { userId: string } = {
      userId: user.id,
      version: 1,
      ...(input?.triggeredByDeployment && { triggeredByDeployment: true })
    };
    const jobMeta: JobMeta = {
      id: faker.string.uuid(),
      retryCount: 0,
      retryLimit: 5
    };

    const walletSettingRepository = mock<WalletSettingRepository>();
    const claim = { id: walletSetting.id, claimedAt: "2026-09-01 12:00:00" };
    walletSettingRepository.findById.mockResolvedValue(walletSetting);
    walletSettingRepository.claimForCharge.mockResolvedValue(
      input?.chargeClaimWon === false ? { won: false, secondsUntilWindowReopen: input?.secondsUntilWindowReopen ?? 0 } : { won: true, claim }
    );
    const autoReloadPauseService = mock<AutoReloadPauseService>();
    autoReloadPauseService.calculateChargeCooldownMinutes.mockReturnValue(input?.chargeCooldownMinutes ?? 60);
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findById.mockResolvedValue(input?.team);
    const deploymentConfig = mockConfigService<DeploymentConfigService>({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: input?.autoTopUpInitialRunwayInHours ?? 4 });
    const balancesService = mock<BalancesService>({
      ensure2floatingDigits: vi.fn().mockImplementation((amount: number) => amount)
    });
    const walletReloadJobService = mock<WalletReloadJobService>();
    const drainingDeploymentService = mock<DrainingDeploymentService>();
    const deploymentRepository = mock<DeploymentRepository>();
    deploymentRepository.countActiveByOwner.mockResolvedValue(input?.activeDeploymentCount ?? 1);
    const paymentMethodService = mock<PaymentMethodService>();
    const stripeTransactionService = mock<StripeTransactionService>();
    stripeTransactionService.createPaymentIntent.mockResolvedValue({
      success: input?.chargeRequiresAction ? false : true,
      ...(input?.chargeRequiresAction && { requiresAction: true, paymentIntentId: "pi_requires_action" }),
      transactionId: faker.string.uuid(),
      transactionStatus: "succeeded"
    });
    const instrumentationService = mock<WalletBalanceReloadCheckInstrumentationService>({
      recordJobExecution: vi.fn(),
      recordReloadTriggered: vi.fn(),
      recordReloadSkipped: vi.fn(),
      recordReloadFailed: vi.fn(),
      recordValidationError: vi.fn(),
      recordSchedulingError: vi.fn(),
      recordDeclineRecordingError: vi.fn()
    });
    const balance = input?.balance ?? 50.0;
    const weeklyCostInDenom = input?.weeklyCostInDenom ?? 50_000_000;
    const weeklyCostInFiat = input?.weeklyCostInFiat ?? 50.0;
    const jobId = input?.jobId ?? faker.string.uuid();

    if (input?.walletSettingNotFound) {
      walletSettingRepository.findInternalWithRelations.mockResolvedValue(undefined);
    } else {
      walletSettingRepository.findInternalWithRelations.mockResolvedValue(walletSettingWithWallet);
    }

    if (!input?.walletSettingNotFound && userWithStripe.stripeCustomerId) {
      balancesService.getDeploymentBalanceInFiat.mockResolvedValue(balance);
      balancesService.toFiatAmount.mockResolvedValue(weeklyCostInFiat);
      drainingDeploymentService.calculateAllDeploymentCostUntilDate.mockResolvedValue(weeklyCostInDenom);
      paymentMethodService.getDefaultPaymentMethod.mockResolvedValue(generatePaymentMethod());
    }

    walletReloadJobService.scheduleForWalletSetting.mockResolvedValue(jobId);

    const userRepository = mock<UserRepository>();
    userRepository.findOneBy.mockResolvedValue(createUser({ id: wallet.userId ?? undefined, accountStatus: "active" }));
    for (const accountStatus of input?.accountStatuses ?? []) {
      userRepository.findOneBy.mockResolvedValueOnce(createUser({ id: wallet.userId ?? undefined, accountStatus }));
    }

    const handler = new WalletBalanceReloadCheckHandler(
      walletSettingRepository,
      balancesService,
      walletReloadJobService,
      paymentMethodService,
      stripeTransactionService,
      drainingDeploymentService,
      deploymentRepository,
      instrumentationService,
      autoReloadPauseService,
      deploymentConfig,
      organizationRepository,
      new AccountStatusGuard(userRepository, mock<AccountStatusService>())
    );

    return {
      handler,
      deploymentConfig,
      walletSettingRepository,
      balancesService,
      walletReloadJobService,
      drainingDeploymentService,
      deploymentRepository,
      paymentMethodService,
      stripeTransactionService,
      instrumentationService,
      autoReloadPauseService,
      organizationRepository,
      userRepository,
      claim,
      walletSetting,
      walletSettingWithWallet,
      wallet,
      job,
      jobMeta
    };
  }
});
