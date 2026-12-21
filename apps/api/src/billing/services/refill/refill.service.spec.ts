import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { BillingConfig } from "@src/billing/providers";
import type { UserWalletRepository } from "@src/billing/repositories";
import type { ManagedSignerService, ManagedUserWalletService } from "@src/billing/services";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import type { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import { CREDIT_IN_FLIGHT_ERROR_CODE, RefillService } from "@src/billing/services/refill/refill.service";
import type { RefundDebitService } from "@src/billing/services/refund-debit/refund-debit.service";
import type { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { UserRepository } from "@src/user/repositories";

import { createOrganization } from "@test/seeders/organization.seeder";
import { createInitializedUserWallet, createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(RefillService.name, () => {
  describe("topUpWallet", () => {
    const userId = "test-user-id";
    const amountUsd = 100;
    const payment = { transactionId: "tx-123" };

    it("credits a team organization's wallet, not the wallet of the member who paid", async () => {
      const { service, userWalletRepository, managedUserWalletService, walletInitializerService, balancesService, analyticsService } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createInitializedUserWallet({ organizationId: team.id });
      walletInitializerService.ensureTeamWallet.mockResolvedValue(teamWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      const result = await service.topUpWallet(amountUsd, { userId, organizationId: team.id, team }, { payment });

      expect(walletInitializerService.ensureTeamWallet).toHaveBeenCalledWith(team, userId);
      expect(walletInitializerService.ensureWallet).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ address: teamWallet.address }));
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_top_up", expect.objectContaining({ amount_cents: amountUsd }));
      expect(result).toEqual({ walletId: teamWallet.id, address: teamWallet.address });
    });

    it("credits the team for a payment whose member has deleted their account, tracking no one", async () => {
      const { service, userWalletRepository, managedUserWalletService, walletInitializerService, balancesService, analyticsService } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createInitializedUserWallet({ organizationId: team.id, abuseLockedAt: new Date() });
      walletInitializerService.ensureTeamWallet.mockResolvedValue(teamWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      userWalletRepository.clearAbuseLock.mockResolvedValue(true);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      const result = await service.topUpWallet(amountUsd, { userId: null, organizationId: team.id, team }, { payment });

      expect(walletInitializerService.ensureTeamWallet).toHaveBeenCalledWith(team, null);
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ address: teamWallet.address }));
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(result).toEqual({ walletId: teamWallet.id, address: teamWallet.address });
    });

    it("refuses to fund anything but a team for a payment no member made", async () => {
      const { service, walletInitializerService, managedUserWalletService, paymentCreditService } = setup();

      await expect(service.topUpWallet(amountUsd, { userId: null, organizationId: "org-personal" }, { payment })).rejects.toMatchObject({ status: 500 });

      expect(walletInitializerService.ensureWallet).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
      expect(paymentCreditService.creditOnce).not.toHaveBeenCalled();
    });

    it.each([
      { case: "a personal organization paid", organizationId: "org-personal" },
      { case: "the transaction names no organization", organizationId: undefined }
    ])("credits the paying user's own wallet when $case", async ({ organizationId }) => {
      const { service, userWalletRepository, walletInitializerService, balancesService } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      await service.topUpWallet(amountUsd, { userId, organizationId }, { payment });

      expect(walletInitializerService.ensureWallet).toHaveBeenCalledWith(userId);
      expect(walletInitializerService.ensureTeamWallet).not.toHaveBeenCalled();
    });

    it("credits the payment once by its transaction and refills the fee allowance of an activated wallet", async () => {
      const {
        service,
        userWalletRepository,
        managedUserWalletService,
        managedSignerService,
        paymentCreditService,
        balancesService,
        walletInitializerService,
        analyticsService
      } = setup();
      const existingWallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(existingWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      managedUserWalletService.authorizeSpending.mockResolvedValue();
      balancesService.refreshUserWalletLimits.mockResolvedValue();

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(walletInitializerService.ensureWallet).toHaveBeenCalledWith(userId);
      expect(paymentCreditService.creditOnce).toHaveBeenCalledWith({
        transactionId: payment.transactionId,
        wallet: { id: existingWallet.id, address: existingWallet.address },
        amountCents: amountUsd,
        bonusCents: 0
      });
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(managedSignerService, {
        address: existingWallet.address,
        derivationIndex: existingWallet.id,
        limits: { fees: 1000 }
      });
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(existingWallet, { endTrial: true });
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_top_up", expect.objectContaining({ amount_cents: amountUsd, amount_usd: 1 }));
    });

    it("fails only once the credit has been recorded when the fee allowance fails", async () => {
      const { service, userWalletRepository, managedUserWalletService, paymentCreditService, balancesService, walletInitializerService } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      const feeError = new Error("fee allowance refused");
      managedUserWalletService.authorizeSpending.mockRejectedValue(feeError);
      let isCreditRecorded = false;
      paymentCreditService.creditOnce.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        isCreditRecorded = true;
      });

      await expect(service.topUpWallet(amountUsd, { userId }, { payment })).rejects.toBe(feeError);

      expect(isCreditRecorded).toBe(true);
      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });

    it("fails without refreshing the wallet's limits when the credit fails", async () => {
      const { service, userWalletRepository, paymentCreditService, balancesService, walletInitializerService } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      const creditError = new Error("credit refused");
      paymentCreditService.creditOnce.mockRejectedValue(creditError);

      await expect(service.topUpWallet(amountUsd, { userId }, { payment })).rejects.toBe(creditError);

      expect(balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });

    it("records the first-purchase bonus the payment carries on its credit", async () => {
      const { service, userWalletRepository, paymentCreditService, walletInitializerService } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);

      await service.topUpWallet(amountUsd, { userId }, { payment: { ...payment, bonusAmountCents: 10 } });

      expect(paymentCreditService.creditOnce).toHaveBeenCalledWith(expect.objectContaining({ amountCents: amountUsd, bonusCents: 10 }));
    });

    it("holds the wallet row before touching the chain, so a concurrent abuse wipe waits for the settlement", async () => {
      const { service, userWalletRepository, managedUserWalletService, walletInitializerService, balancesService } = setup();
      const existingWallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(existingWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      userWalletRepository.findOneByAndLock.mockResolvedValue(existingWallet);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(userWalletRepository.findOneByAndLock).toHaveBeenCalledWith({ id: existingWallet.id });
      expect(userWalletRepository.findOneByAndLock.mock.invocationCallOrder[0]).toBeLessThan(
        managedUserWalletService.authorizeSpending.mock.invocationCallOrder[0]
      );
    });

    it("refuses to credit a team that was deleted while the payment settled, reading the team only once the wallet is locked", async () => {
      const { service, userWalletRepository, managedUserWalletService, paymentCreditService, walletInitializerService, organizationRepository } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createInitializedUserWallet({ organizationId: team.id });
      walletInitializerService.ensureTeamWallet.mockResolvedValue(teamWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      userWalletRepository.findOneByAndLock.mockResolvedValue(teamWallet);
      organizationRepository.findById.mockResolvedValue({ ...team, deletedAt: new Date() });

      await expect(service.topUpWallet(amountUsd, { userId, organizationId: team.id, team }, { payment })).rejects.toMatchObject({
        status: 409,
        errorCode: "organization_deleted",
        message: "The team organization was deleted, so its wallet takes no more credits"
      });
      expect(organizationRepository.findById).toHaveBeenCalledWith(team.id);
      expect(organizationRepository.findById.mock.invocationCallOrder[0]).toBeGreaterThan(userWalletRepository.findOneByAndLock.mock.invocationCallOrder[0]);
      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
      expect(paymentCreditService.creditOnce).not.toHaveBeenCalled();
    });

    it("credits a team that is still live once its wallet is locked", async () => {
      const { service, userWalletRepository, managedUserWalletService, walletInitializerService, organizationRepository, balancesService } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createInitializedUserWallet({ organizationId: team.id });
      walletInitializerService.ensureTeamWallet.mockResolvedValue(teamWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      userWalletRepository.findOneByAndLock.mockResolvedValue(teamWallet);
      organizationRepository.findById.mockResolvedValue(team);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      expect(await service.topUpWallet(amountUsd, { userId, organizationId: team.id, team }, { payment })).toEqual({
        walletId: teamWallet.id,
        address: teamWallet.address
      });
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledTimes(1);
    });

    it("reads no organization for a payment into a member's own wallet", async () => {
      const { service, userWalletRepository, walletInitializerService, organizationRepository, balancesService } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(organizationRepository.findById).not.toHaveBeenCalled();
    });

    it("asks to clear the abuse lock on every payment, so a lock applied after the wallet was read is still cleared", async () => {
      const { service, userWalletRepository, walletInitializerService, balancesService, analyticsService, logger } = setup();
      const unlockedWallet = createInitializedUserWallet({ userId, abuseLockedAt: null, abuseLockedReason: null });
      walletInitializerService.ensureWallet.mockResolvedValue(unlockedWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);
      userWalletRepository.clearAbuseLock.mockResolvedValue(true);

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(userWalletRepository.clearAbuseLock).toHaveBeenCalledWith(unlockedWallet.id);
      expect(logger.info).toHaveBeenCalledWith({ event: "WALLET_ABUSE_LOCK_CLEARED", walletId: unlockedWallet.id, userId: unlockedWallet.userId });
      expect(analyticsService.track).toHaveBeenCalledWith(unlockedWallet.userId, "account_restriction_lifted", { lifted_by: "payment" });
    });

    it("credits the wallet but keeps its abuse lock when the top-up opts out of lifting it", async () => {
      const { service, userWalletRepository, managedUserWalletService, walletInitializerService, balancesService, analyticsService } = setup();
      const lockedWallet = createInitializedUserWallet({ userId, abuseLockedAt: new Date(), abuseLockedReason: "trial_abuse" });
      walletInitializerService.ensureWallet.mockResolvedValue(lockedWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);
      userWalletRepository.clearAbuseLock.mockResolvedValue(true);

      await service.topUpWallet(amountUsd, { userId }, { payment, liftAbuseLock: false });

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalled();
      expect(userWalletRepository.clearAbuseLock).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalledWith(userId, "account_restriction_lifted", expect.anything());
    });

    it("does not report a cleared lock when the wallet held none", async () => {
      const { service, userWalletRepository, walletInitializerService, balancesService, analyticsService, logger } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);
      userWalletRepository.clearAbuseLock.mockResolvedValue(false);

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "WALLET_ABUSE_LOCK_CLEARED" }));
      expect(analyticsService.track).not.toHaveBeenCalledWith(userId, "account_restriction_lifted", expect.anything());
    });

    it("settles the payment even when clearing the abuse lock fails", async () => {
      const { service, userWalletRepository, walletInitializerService, balancesService, analyticsService, logger } = setup();
      const wallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(wallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      balancesService.retrieveDeploymentLimit.mockResolvedValue(0);
      const error = new Error("deadlock detected");
      userWalletRepository.clearAbuseLock.mockRejectedValue(error);

      await expect(service.topUpWallet(amountUsd, { userId }, { payment })).resolves.toEqual({ walletId: wallet.id, address: wallet.address });

      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_top_up", expect.objectContaining({ amount_cents: amountUsd }));
      expect(logger.error).toHaveBeenCalledWith({ event: "WALLET_ABUSE_LOCK_CLEAR_FAILED", walletId: wallet.id, userId: wallet.userId, error });
    });

    it("attaches payment context to the balance_top_up analytics event", async () => {
      const { service, userWalletRepository, managedUserWalletService, balancesService, analyticsService, walletInitializerService } = setup();
      const existingWallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(existingWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      managedUserWalletService.authorizeSpending.mockResolvedValue();
      balancesService.retrieveDeploymentLimit.mockResolvedValue(5000);
      balancesService.refreshUserWalletLimits.mockResolvedValue();

      await service.topUpWallet(
        amountUsd,
        { userId },
        {
          payment: {
            currency: "usd",
            cardBrand: "visa",
            paymentMethodType: "card",
            transactionId: "tx-123",
            source: "payment_intent",
            isAutoRecharge: true,
            bonusAmountCents: 10
          }
        }
      );

      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_top_up", {
        amount_cents: amountUsd,
        amount_usd: 1,
        currency: "usd",
        card_brand: "visa",
        payment_method_type: "card",
        transaction_id: "tx-123",
        source: "payment_intent",
        auto_recharge: true,
        bonus_amount_cents: 10
      });
    });

    it("does not end trial when endTrial option is false", async () => {
      const { service, userWalletRepository, managedUserWalletService, balancesService, walletInitializerService } = setup();
      const existingWallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(existingWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      managedUserWalletService.authorizeSpending.mockResolvedValue();
      balancesService.retrieveDeploymentLimit.mockResolvedValue(5000);
      balancesService.refreshUserWalletLimits.mockResolvedValue();

      await service.topUpWallet(amountUsd, { userId }, { endTrial: false, payment });

      expect(userWalletRepository.claimActivation).toHaveBeenCalledWith(existingWallet.id, { endTrial: false });
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(existingWallet, { endTrial: false });
    });

    it("activates a non-activated wallet on first funding", async () => {
      const { service, userWalletRepository, walletInitializerService, balancesService, managedUserWalletService, paymentCreditService, analyticsService } =
        setup();
      const wallet = createInitializedUserWallet({ userId, activatedAt: null });
      const activatedWallet = { ...wallet, activatedAt: new Date() };
      walletInitializerService.ensureWallet.mockResolvedValue(wallet);
      userWalletRepository.claimActivation.mockResolvedValue(activatedWallet);
      managedUserWalletService.authorizeSpending.mockResolvedValue();
      balancesService.refreshUserWalletLimits.mockResolvedValue();

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(walletInitializerService.ensureWallet).toHaveBeenCalledWith(userId);
      expect(userWalletRepository.claimActivation).toHaveBeenCalledWith(wallet.id, { endTrial: true });
      expect(paymentCreditService.creditOnce).toHaveBeenCalledWith(expect.objectContaining({ wallet: { id: wallet.id, address: wallet.address } }));
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(activatedWallet, { endTrial: true });
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_top_up", expect.objectContaining({ amount_cents: amountUsd, amount_usd: 1 }));
    });

    it("forgets a refused trial once the payment activates the user's own wallet", async () => {
      const { service, userWalletRepository, walletInitializerService, userRepository } = setup();
      const wallet = createInitializedUserWallet({ userId, activatedAt: null });
      walletInitializerService.ensureWallet.mockResolvedValue(wallet);
      userWalletRepository.claimActivation.mockResolvedValue({ ...wallet, activatedAt: new Date() });

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(userRepository.clearTrialUnavailable).toHaveBeenCalledTimes(1);
      expect(userRepository.clearTrialUnavailable).toHaveBeenCalledWith(userId);
    });

    it("leaves a refused trial as it was for a payment to a wallet already activated", async () => {
      const { service, userWalletRepository, walletInitializerService, userRepository } = setup();
      walletInitializerService.ensureWallet.mockResolvedValue(createInitializedUserWallet({ userId }));
      userWalletRepository.claimActivation.mockResolvedValue(undefined);

      await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(userRepository.clearTrialUnavailable).not.toHaveBeenCalled();
    });

    it("leaves a refused trial as it was for a payment activating a team organization's wallet", async () => {
      const { service, userWalletRepository, walletInitializerService, userRepository } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createOrganizationWallet({ organizationId: team.id, activatedAt: null });
      walletInitializerService.ensureTeamWallet.mockResolvedValue(teamWallet);
      userWalletRepository.claimActivation.mockResolvedValue({ ...teamWallet, activatedAt: new Date() });

      await service.topUpWallet(amountUsd, { userId, organizationId: team.id, team }, { payment });

      expect(userRepository.clearTrialUnavailable).not.toHaveBeenCalled();
    });

    it("returns the credited wallet identifiers so the caller can fund its draining deployments", async () => {
      const { service, userWalletRepository, managedUserWalletService, balancesService, walletInitializerService } = setup();
      const existingWallet = createInitializedUserWallet({ userId });
      walletInitializerService.ensureWallet.mockResolvedValue(existingWallet);
      userWalletRepository.claimActivation.mockResolvedValue(undefined);
      managedUserWalletService.authorizeSpending.mockResolvedValue();
      balancesService.retrieveDeploymentLimit.mockResolvedValue(5000);
      balancesService.refreshUserWalletLimits.mockResolvedValue();

      const result = await service.topUpWallet(amountUsd, { userId }, { payment });

      expect(result).toEqual({ walletId: existingWallet.id, address: existingWallet.address });
    });

    function setup() {
      const billingConfig = mock<BillingConfig>();
      const userWalletRepository = mock<UserWalletRepository>();
      const managedUserWalletService = mock<ManagedUserWalletService>();
      const managedSignerService = mock<ManagedSignerService>();
      const balancesService = mock<BalancesService>();
      const paymentCreditService = mock<PaymentCreditService>();
      const walletInitializerService = mock<WalletInitializerService>();
      const analyticsService = mock<AnalyticsService>();
      const organizationRepository = mock<OrganizationRepository>();
      const userRepository = mock<UserRepository>();
      const logger = mock<ReturnType<CreateLogger>>();
      const createLogger = vi.fn<CreateLogger>(() => logger);

      billingConfig.FEE_ALLOWANCE_REFILL_AMOUNT = 1000;

      const service = new RefillService(
        billingConfig,
        userWalletRepository,
        managedUserWalletService,
        managedSignerService,
        balancesService,
        paymentCreditService,
        mock<RefundDebitService>(),
        walletInitializerService,
        analyticsService,
        organizationRepository,
        userRepository,
        createLogger
      );

      return {
        service,
        billingConfig,
        userWalletRepository,
        managedUserWalletService,
        managedSignerService,
        balancesService,
        paymentCreditService,
        walletInitializerService,
        analyticsService,
        organizationRepository,
        userRepository,
        logger
      };
    }
  });

  describe("reduceWalletBalance", () => {
    const userId = "test-user-id";
    const refund = { currency: "usd", transactionId: "tx-456", refundedBefore: 0, refundedAfter: 100 };

    it("debits the team organization's wallet the transaction names as payer", async () => {
      const { service, userWalletRepository, refundDebitService, analyticsService } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createUserWallet({ organizationId: team.id, address: "akash1team..." });
      userWalletRepository.findOneByOrganizationId.mockResolvedValue(teamWallet);

      await service.reduceWalletBalance(100, { userId, organizationId: team.id, team }, refund);

      expect(userWalletRepository.findOneByOrganizationId).toHaveBeenCalledWith(team.id);
      expect(userWalletRepository.findOneBy).not.toHaveBeenCalled();
      expect(refundDebitService.debitOnce).toHaveBeenCalledWith(expect.objectContaining({ wallet: { id: teamWallet.id, address: "akash1team..." } }));
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_refund", expect.objectContaining({ amount_cents: 100 }));
    });

    it("reduces the team wallet row it locked, so a concurrent credit of the team waits for it", async () => {
      const { service, userWalletRepository, managedUserWalletService, balancesService } = setup();
      const team = createOrganization({ type: "team" });
      const teamWallet = createUserWallet({ organizationId: team.id, address: "akash1stale" });
      userWalletRepository.findOneByOrganizationId.mockResolvedValue(teamWallet);
      userWalletRepository.findOneByAndLock.mockResolvedValue({ ...teamWallet, address: "akash1locked" });
      balancesService.retrieveDeploymentLimit.mockResolvedValue(5000000);

      await service.reduceWalletBalance(100, { userId, organizationId: team.id, team }, refund);

      expect(userWalletRepository.findOneByAndLock).toHaveBeenCalledWith({ id: teamWallet.id });
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ address: "akash1locked" }));
    });

    it("debits the team for a refund whose member has deleted their account, tracking no one", async () => {
      const { service, userWalletRepository, refundDebitService, analyticsService } = setup();
      const team = createOrganization({ type: "team" });
      userWalletRepository.findOneByOrganizationId.mockResolvedValue(createUserWallet({ organizationId: team.id, address: "akash1team..." }));

      await service.reduceWalletBalance(100, { userId: null, organizationId: team.id, team }, refund);

      expect(refundDebitService.debitOnce).toHaveBeenCalledWith(expect.objectContaining({ wallet: expect.objectContaining({ address: "akash1team..." }) }));
      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("never looks for a user's own wallet to debit for a refund no member made", async () => {
      const { service, userWalletRepository, refundDebitService } = setup();

      await expect(service.reduceWalletBalance(100, { userId: null, organizationId: null }, refund)).rejects.toMatchObject({ status: 500 });

      expect(userWalletRepository.findOneBy).not.toHaveBeenCalled();
      expect(refundDebitService.debitOnce).not.toHaveBeenCalled();
    });

    it("debits the deployment allowance by the refund once and refills the fee allowance", async () => {
      const { service, userWalletRepository, managedUserWalletService, managedSignerService, refundDebitService, balancesService, analyticsService, logger } =
        setup();
      const existingWallet = createUserWallet({ userId, address: "akash1test..." });
      userWalletRepository.findOneBy.mockResolvedValue(existingWallet);
      refundDebitService.debitOnce.mockResolvedValue({ previousLimit: 5_000_000, nextLimit: 4_000_000 });

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(userWalletRepository.findOneBy).toHaveBeenCalledWith({ userId });
      expect(refundDebitService.debitOnce).toHaveBeenCalledWith({
        transactionId: "tx-456",
        wallet: { id: existingWallet.id, address: existingWallet.address },
        refundedBefore: 0,
        refundedAfter: 100,
        amountCents: 100
      });
      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(managedSignerService, {
        address: existingWallet.address,
        derivationIndex: existingWallet.id,
        limits: { fees: 1000 }
      });
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(existingWallet);
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_refund", expect.objectContaining({ amount_cents: 100, amount_usd: 1 }));
      expect(logger.info).toHaveBeenCalledWith({ event: "WALLET_BALANCE_REDUCED", userId, amountUsd: 100, previousLimit: 5_000_000, nextLimit: 4_000_000 });
    });

    it("refills the fee allowance and finishes the refund when an earlier delivery already landed its debit", async () => {
      const { service, userWalletRepository, managedUserWalletService, refundDebitService, balancesService, analyticsService, logger } = setup();
      const existingWallet = createUserWallet({ userId, address: "akash1test..." });
      userWalletRepository.findOneBy.mockResolvedValue(existingWallet);
      refundDebitService.debitOnce.mockResolvedValue(undefined);

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(managedUserWalletService.authorizeSpending).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ limits: { fees: 1000 } }));
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(existingWallet);
      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_refund", expect.objectContaining({ amount_cents: 100 }));
      expect(logger.info).toHaveBeenCalledWith({ event: "WALLET_BALANCE_REDUCED", userId, amountUsd: 100, previousLimit: undefined, nextLimit: undefined });
    });

    it("attaches payment context to the balance_refund analytics event", async () => {
      const { service, userWalletRepository, analyticsService } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(analyticsService.track).toHaveBeenCalledWith(userId, "balance_refund", {
        amount_cents: 100,
        amount_usd: 1,
        currency: "usd",
        transaction_id: "tx-456"
      });
    });

    it("refuses the debit while a credit to the same wallet is still landing", async () => {
      const { service, userWalletRepository, paymentCreditService, refundDebitService, managedUserWalletService, analyticsService, logger } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      paymentCreditService.isCreditInFlight.mockResolvedValue(true);

      await expect(service.reduceWalletBalance(100, { userId }, refund)).rejects.toMatchObject({
        status: 409,
        errorCode: CREDIT_IN_FLIGHT_ERROR_CODE,
        message: "A credit to this wallet is still landing, so the refund is applied once it has"
      });

      expect(paymentCreditService.isCreditInFlight).toHaveBeenCalledWith("akash1test...");
      expect(refundDebitService.debitOnce).not.toHaveBeenCalled();
      expect(managedUserWalletService.authorizeSpending).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "WALLET_REDUCE_CREDIT_IN_FLIGHT", address: "akash1test..." });
    });

    it.each([
      { failing: "debit", fail: ({ refundDebitService }: Mocks, error: Error) => refundDebitService.debitOnce.mockRejectedValue(error) },
      {
        failing: "fee refill",
        fail: ({ managedUserWalletService }: Mocks, error: Error) => managedUserWalletService.authorizeSpending.mockRejectedValue(error)
      }
    ])("fails without refreshing the wallet's limits once both grants have settled when the $failing fails", async ({ fail }) => {
      const mocks = setup();
      const error = new Error("grant failed");
      mocks.userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      fail(mocks, error);

      await expect(mocks.service.reduceWalletBalance(100, { userId }, refund)).rejects.toBe(error);

      expect(mocks.refundDebitService.debitOnce).toHaveBeenCalled();
      expect(mocks.managedUserWalletService.authorizeSpending).toHaveBeenCalled();
      expect(mocks.balancesService.refreshUserWalletLimits).not.toHaveBeenCalled();
    });

    it("reports no shortfall when the allowance covers the whole reduction", async () => {
      const { service, userWalletRepository, refundDebitService } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      refundDebitService.debitOnce.mockResolvedValue({ previousLimit: 1_000_000, nextLimit: 0 });

      await expect(service.reduceWalletBalance(100, { userId }, refund)).resolves.toEqual({ shortfallCents: 0 });
    });

    it("reports no shortfall when an earlier delivery already landed the debit", async () => {
      const { service, userWalletRepository, refundDebitService } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      refundDebitService.debitOnce.mockResolvedValue(undefined);

      await expect(service.reduceWalletBalance(100, { userId }, refund)).resolves.toEqual({ shortfallCents: 0 });
    });

    it("reports the part of the reduction the allowance could not cover", async () => {
      const { service, userWalletRepository, refundDebitService } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      refundDebitService.debitOnce.mockResolvedValue({ previousLimit: 50_000, nextLimit: 0 });

      await expect(service.reduceWalletBalance(100, { userId }, refund)).resolves.toEqual({ shortfallCents: 95 });
    });

    it("rounds a shortfall of a fraction of a cent up to the next cent", async () => {
      const { service, userWalletRepository, refundDebitService } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(createUserWallet({ userId, address: "akash1test..." }));
      refundDebitService.debitOnce.mockResolvedValue({ previousLimit: 12_345, nextLimit: 0 });

      await expect(service.reduceWalletBalance(100, { userId }, refund)).resolves.toEqual({ shortfallCents: 99 });
    });

    it("reduces the wallet row it locked, so a concurrent credit of the same wallet waits for it", async () => {
      const { service, userWalletRepository, refundDebitService, paymentCreditService, balancesService } = setup();
      const wallet = createUserWallet({ userId, address: "akash1stale" });
      const lockedWallet = { ...wallet, address: "akash1locked" };
      userWalletRepository.findOneBy.mockResolvedValue(wallet);
      userWalletRepository.findOneByAndLock.mockResolvedValue(lockedWallet);

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(userWalletRepository.findOneByAndLock).toHaveBeenCalledWith({ id: wallet.id });
      expect(paymentCreditService.isCreditInFlight).toHaveBeenCalledWith("akash1locked");
      expect(refundDebitService.debitOnce).toHaveBeenCalledWith(expect.objectContaining({ wallet: { id: wallet.id, address: "akash1locked" } }));
      expect(balancesService.refreshUserWalletLimits).toHaveBeenCalledWith(lockedWallet);
    });

    it("reports the whole reduction as a shortfall when the user has no wallet", async () => {
      const { service, userWalletRepository } = setup();
      userWalletRepository.findOneBy.mockResolvedValue(undefined);

      await expect(service.reduceWalletBalance(100, { userId }, refund)).resolves.toEqual({ shortfallCents: 100 });
    });

    it("does nothing when wallet does not exist", async () => {
      const { service, userWalletRepository, refundDebitService, analyticsService } = setup();

      userWalletRepository.findOneBy.mockResolvedValue(undefined);

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(refundDebitService.debitOnce).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("does nothing when wallet has no address", async () => {
      const { service, userWalletRepository, refundDebitService, analyticsService } = setup();
      const walletWithoutAddress = createUserWallet({ userId, address: null });

      userWalletRepository.findOneBy.mockResolvedValue(walletWithoutAddress);

      await service.reduceWalletBalance(100, { userId }, refund);

      expect(refundDebitService.debitOnce).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    type Mocks = ReturnType<typeof setup>;

    function setup() {
      const billingConfig = mock<BillingConfig>();
      const userWalletRepository = mock<UserWalletRepository>();
      const managedUserWalletService = mock<ManagedUserWalletService>();
      const managedSignerService = mock<ManagedSignerService>();
      const balancesService = mock<BalancesService>();
      const paymentCreditService = mock<PaymentCreditService>();
      const refundDebitService = mock<RefundDebitService>();
      const walletInitializerService = mock<WalletInitializerService>();
      const analyticsService = mock<AnalyticsService>();
      const organizationRepository = mock<OrganizationRepository>();
      const userRepository = mock<UserRepository>();
      const logger = mock<ReturnType<CreateLogger>>();
      const createLogger = vi.fn<CreateLogger>(() => logger);

      billingConfig.FEE_ALLOWANCE_REFILL_AMOUNT = 1000;
      paymentCreditService.isCreditInFlight.mockResolvedValue(false);
      refundDebitService.debitOnce.mockResolvedValue({ previousLimit: 5_000_000, nextLimit: 4_000_000 });

      const service = new RefillService(
        billingConfig,
        userWalletRepository,
        managedUserWalletService,
        managedSignerService,
        balancesService,
        paymentCreditService,
        refundDebitService,
        walletInitializerService,
        analyticsService,
        organizationRepository,
        userRepository,
        createLogger
      );

      return {
        service,
        billingConfig,
        userWalletRepository,
        managedUserWalletService,
        managedSignerService,
        balancesService,
        paymentCreditService,
        refundDebitService,
        walletInitializerService,
        analyticsService,
        organizationRepository,
        userRepository,
        logger
      };
    }
  });
});
