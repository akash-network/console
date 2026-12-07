import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import { addDays, subDays } from "date-fns";
import createError from "http-errors";
import Stripe from "stripe";
import { container } from "tsyringe";

import { ReverseDeletedPaymentCommission } from "@src/affiliate/services/affiliate-commission/reverse-deleted-payment-commission.job";
import { SyncAffiliateCommission } from "@src/affiliate/services/affiliate-commission/sync-affiliate-commission.job";
import type { AuthService } from "@src/auth/services/auth.service";
import { FundDrainingDeploymentsCommand } from "@src/billing/commands/fund-draining-deployments.command";
import { IssueCardPaymentInvoiceCommand } from "@src/billing/commands/issue-card-payment-invoice.command";
import { type StripeTransactionOutput, StripeTransactionRepository } from "@src/billing/repositories";
import { FirstPurchaseBonusWinBackRepository } from "@src/billing/repositories/first-purchase-bonus-win-back/first-purchase-bonus-win-back.repository";
import { FirstPurchaseBonusService } from "@src/billing/services/first-purchase-bonus/first-purchase-bonus.service";
import { PayerService } from "@src/billing/services/payer/payer.service";
import type { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import type { RefillService } from "@src/billing/services/refill/refill.service";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TimerService } from "@src/core/services/timer/timer.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { AUTO_RECHARGE_METADATA_KEY, REFUND_BEFORE_CREDIT_ERROR_CODE, StripeTransactionService } from "./stripe-transaction.service";

import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedPersonalOrganizationIdOf, seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganization } from "@test/seeders/organization.seeder";
import { createTestUser } from "@test/seeders/user-test.seeder";
import { waitForLockWait } from "@test/services/lock-wait";

/**
 * These cover the webhook-facing settlement/refund methods, which route through `@WithTransaction`
 * writers that open a real DB transaction and so can't run as unit specs — they live here (DB-backed
 * `integration` project). The repositories are still mocked, except where a test needs a database
 * constraint to fire.
 */
describe(StripeTransactionService.name, () => {
  const DISPUTE_OPENED_AT = 1791400000;
  const DISPUTE_FUNDS_WITHDRAWN_AT = 1791400060;
  const DISPUTE_CLOSED_AT = 1791460000;

  describe("settlePaymentIntent", () => {
    it("tops up wallet and updates transaction on successful payment", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, stripe, domainEventsService, toppedUpWallet } = setup();
      const mockUser = createTestUser();
      const chargeId = "ch_123";
      const paymentIntentId = "pi_123";
      const amount = 10000;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-123", type: "payment_intent", status: "created", amount, currency: "usd" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      vi.spyOn(stripe.charges, "retrieve").mockResolvedValue(
        mock<Stripe.Response<Stripe.Charge>>({
          id: chargeId,
          payment_method_details: { card: { brand: "visa", last4: "4242" } },
          receipt_url: "https://receipt.url"
        })
      );

      const event = createPaymentIntentSucceededEvent({
        id: paymentIntentId,
        customer: mockUser.stripeCustomerId,
        amount,
        amount_received: amount,
        latest_charge: chargeId,
        payment_method_types: ["card"],
        metadata: { internal_transaction_id: internalTransaction.id }
      });

      await service.settlePaymentIntent(event);

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: mockUser.stripeCustomerId });
      expect(stripe.charges.retrieve).toHaveBeenCalledWith(chargeId);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(internalTransaction.id, {
        status: "succeeded",
        stripeChargeId: chargeId,
        paymentMethodType: "card",
        cardBrand: "visa",
        cardLast4: "4242",
        receiptUrl: "https://receipt.url",
        stripePaymentIntentId: paymentIntentId
      });
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: {
            currency: internalTransaction.currency,
            cardBrand: "visa",
            paymentMethodType: "card",
            transactionId: internalTransaction.id,
            source: "payment_intent",
            isAutoRecharge: false
          }
        }
      );
      expect(domainEventsService.publish).toHaveBeenCalledWith(expect.objectContaining({ name: FundDrainingDeploymentsCommand.name, data: toppedUpWallet }), {
        singletonKey: `${FundDrainingDeploymentsCommand.name}.${toppedUpWallet.walletId}`
      });
    });

    it("queues the invoice of a settled card payment while invoices are on for the buyer", async () => {
      const { service, userRepository, stripeTransactionRepository, domainEventsService, featureFlagsService } = setup();
      const mockUser = createTestUser();
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created", amount: 1500 });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      featureFlagsService.isEnabled.mockImplementation(flag => flag === FeatureFlags.INVOICES);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_inv",
          customer: mockUser.stripeCustomerId,
          amount: 1500,
          metadata: { internal_transaction_id: transaction.id }
        })
      );

      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.INVOICES, { userId: mockUser.id });
      expect(domainEventsService.publish).toHaveBeenCalledWith(new IssueCardPaymentInvoiceCommand({ transactionId: transaction.id }));
    });

    it("queues no invoice while invoices are off for the buyer", async () => {
      const { service, userRepository, stripeTransactionRepository, domainEventsService } = setup();
      const mockUser = createTestUser();
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created", amount: 1500 });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_inv",
          customer: mockUser.stripeCustomerId,
          amount: 1500,
          metadata: { internal_transaction_id: transaction.id }
        })
      );

      expect(domainEventsService.publish).not.toHaveBeenCalledWith(expect.any(IssueCardPaymentInvoiceCommand));
    });

    it("queues the affiliate commission sync of the settled card payment", async () => {
      const { service, userRepository, stripeTransactionRepository, jobQueueService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created" });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: internalTransaction.amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new SyncAffiliateCommission({ transactionId: internalTransaction.id, trigger: "settlement" }));
    });

    it("credits nothing when the affiliate commission sync cannot be queued, so the retried webhook credits the payer only once", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created" });
      const error = new Error("Queue SyncAffiliateCommission does not exist");
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(
        service.settlePaymentIntent(
          createPaymentIntentSucceededEvent({
            id: "pi_123",
            customer: mockUser.stripeCustomerId,
            amount: internalTransaction.amount,
            metadata: { internal_transaction_id: internalTransaction.id }
          })
        )
      ).rejects.toBe(error);

      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it.each(["succeeded", "refunded"] as const)("does not queue another affiliate commission sync for a payment already %s", async status => {
      const { service, userRepository, stripeTransactionRepository, jobQueueService } = setup();
      const mockUser = createTestUser();
      const settledTransaction = generateDatabaseStripeTransaction({ type: "payment_intent", status });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(settledTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(settledTransaction);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: settledTransaction.amount,
          metadata: { internal_transaction_id: settledTransaction.id }
        })
      );

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("returns early when customer ID is missing", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "created" }));

      await service.settlePaymentIntent(createPaymentIntentSucceededEvent({ id: "pi_123", customer: null, amount: 10000, metadata: {} }));

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("returns early when user is not found", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "created" }));
      userRepository.findOneBy.mockResolvedValue(undefined);

      await service.settlePaymentIntent(createPaymentIntentSucceededEvent({ id: "pi_123", customer: "cus_unknown", amount: 10000, metadata: {} }));

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_unknown" });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("returns early when payment was already processed (idempotency)", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, domainEventsService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-123", status: "succeeded" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: 10000,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(stripeTransactionRepository.findById).toHaveBeenCalledWith(internalTransaction.id);
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(domainEventsService.publish).not.toHaveBeenCalled();
    });

    it("does not re-settle a refunded transaction when the success webhook is redelivered", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, domainEventsService } = setup();
      const mockUser = createTestUser();
      const refundedTransaction = generateDatabaseStripeTransaction({ id: "tx-refunded", status: "refunded" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(refundedTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(refundedTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_refunded",
          customer: mockUser.stripeCustomerId,
          amount: 10000,
          metadata: { internal_transaction_id: refundedTransaction.id, auto_recharge: "true" }
        })
      );

      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(domainEventsService.publish).not.toHaveBeenCalled();
      expect(outcome.autoRecharge).toBeUndefined();
    });

    it("skips a payment-method validation intent without touching the transaction", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({ id: "pi_123", customer: "cus_123", amount: 10000, metadata: { type: "payment_method_validation" } })
      );

      expect(stripeTransactionRepository.findById).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.findByPaymentIntentId).not.toHaveBeenCalled();
      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("throws when no transaction can be matched to the payment intent", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(undefined);

      await expect(
        service.settlePaymentIntent(createPaymentIntentSucceededEvent({ id: "pi_123", customer: "cus_123", amount: 10000, metadata: {} }))
      ).rejects.toMatchObject({ status: 500 });
    });

    it("consults the first-purchase bonus service with the locked transaction before flipping its status", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });
      const amount = 10000;

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(firstPurchaseBonusService.getEligibleBonusAmount).toHaveBeenCalledWith(internalTransaction, amount);
      expect(firstPurchaseBonusService.getEligibleBonusAmount.mock.invocationCallOrder[0]).toBeLessThan(
        stripeTransactionRepository.updateById.mock.invocationCallOrder[0]
      );
    });

    it("tops up the combined amount, persists the bonus and returns the grant when the bonus applies", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });
      const amount = 15000;
      const bonusAmount = 1500;

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: bonusAmount, window: "small_first_purchase" });

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(internalTransaction.id, expect.objectContaining({ status: "succeeded" }));
      expect(firstPurchaseBonusService.recordGrant).toHaveBeenCalledWith(internalTransaction, bonusAmount);
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount + bonusAmount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: {
            currency: internalTransaction.currency,
            cardBrand: undefined,
            paymentMethodType: undefined,
            transactionId: internalTransaction.id,
            source: "payment_intent",
            isAutoRecharge: false,
            bonusAmountCents: bonusAmount
          }
        }
      );
      expect(firstPurchaseBonusService.trackBonusGranted).toHaveBeenCalledWith(mockUser.id, amount, bonusAmount, "small_first_purchase");
      expect(outcome.bonusGrant).toEqual({ userId: mockUser.id, bonusAmountCents: bonusAmount, paidAmountCents: amount });
    });

    it("returns undefined and keeps the top-up untouched when no bonus applies", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });
      const amount = 10000;

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(
        internalTransaction.id,
        expect.not.objectContaining({ bonusAmount: expect.anything() })
      );
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        expect.anything()
      );
      expect(firstPurchaseBonusService.trackBonusGranted).not.toHaveBeenCalled();
      expect(outcome.bonusGrant).toBeUndefined();
    });

    it("credits the payment without the bonus when recording the bonus is refused", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });
      const amount = 15000;

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: 1500, window: null });
      firstPurchaseBonusService.recordGrant.mockResolvedValue(0);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(internalTransaction.id, expect.objectContaining({ status: "succeeded" }));
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: {
            currency: internalTransaction.currency,
            cardBrand: undefined,
            paymentMethodType: undefined,
            transactionId: internalTransaction.id,
            source: "payment_intent",
            isAutoRecharge: false
          }
        }
      );
      expect(firstPurchaseBonusService.trackBonusGranted).not.toHaveBeenCalled();
      expect(outcome.bonusGrant).toBeUndefined();
      expect(outcome.creditsAdded).toMatchObject({ paidAmountCents: amount, bonusAmountCents: 0 });
    });

    it("returns the bonus window a payment that earned no bonus opens", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created", userId: mockUser.id });
      const bonusWindowOpened = { userId: mockUser.id, reason: "small_first_purchase" as const, closesAt: "2026-10-26T18:00:00.000Z" };

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.findWindowOpenedBy.mockResolvedValue(bonusWindowOpened);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: 2000,
          amount_received: 2000,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(firstPurchaseBonusService.findWindowOpenedBy).toHaveBeenCalledExactlyOnceWith(internalTransaction);
      expect(outcome.bonusWindowOpened).toEqual(bonusWindowOpened);
    });

    it("looks for no bonus window when the payment earned the bonus", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: 1500, window: null });

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: 15000,
          amount_received: 15000,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(firstPurchaseBonusService.findWindowOpenedBy).not.toHaveBeenCalled();
      expect(outcome.bonusWindowOpened).toBeUndefined();
    });

    it("looks for a bonus window when recording the bonus is refused", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "created" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: 1500, window: null });
      firstPurchaseBonusService.recordGrant.mockResolvedValue(0);

      await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: 15000,
          amount_received: 15000,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(firstPurchaseBonusService.findWindowOpenedBy).toHaveBeenCalledExactlyOnceWith(internalTransaction);
    });

    it("returns no bonus window when the transaction was already settled", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ status: "succeeded" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_123",
          customer: mockUser.stripeCustomerId,
          amount: 2000,
          amount_received: 2000,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(firstPurchaseBonusService.findWindowOpenedBy).not.toHaveBeenCalled();
      expect(outcome.bonusWindowOpened).toBeUndefined();
    });

    it("returns the auto recharge and reports the top-up as automatic when the payment intent carries the auto_recharge marker", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, toppedUpWallet } = setup();
      const mockUser = createTestUser();
      const amount = 5000;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-auto", type: "payment_intent", status: "created", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_auto",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id, auto_recharge: "true" }
        })
      );

      expect(outcome.autoRecharge).toEqual({
        userId: mockUser.id,
        transactionId: internalTransaction.id,
        amountCents: amount,
        walletId: toppedUpWallet.walletId
      });
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: expect.objectContaining({ transactionId: internalTransaction.id, isAutoRecharge: true })
        }
      );
    });

    it("does not return an auto recharge when the transaction was already settled", async () => {
      const { service, userRepository, stripeTransactionRepository } = setup();
      const mockUser = createTestUser();
      const amount = 5000;
      const settledTransaction = generateDatabaseStripeTransaction({ id: "tx-auto", type: "payment_intent", status: "succeeded", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(settledTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(settledTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_auto",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: settledTransaction.id, auto_recharge: "true" }
        })
      );

      expect(outcome.autoRecharge).toBeUndefined();
    });

    it("does not return an auto recharge for a manual Add Funds charge without the marker", async () => {
      const { service, userRepository, stripeTransactionRepository } = setup();
      const mockUser = createTestUser();
      const amount = 5000;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-manual", type: "payment_intent", status: "created", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_manual",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(outcome.autoRecharge).toBeUndefined();
    });

    it("returns the credits added by a card purchase, including its first-purchase bonus", async () => {
      const { service, userRepository, stripeTransactionRepository, firstPurchaseBonusService } = setup();
      const mockUser = createTestUser();
      const amount = 15000;
      const bonusAmount = 1500;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-card", type: "payment_intent", status: "created", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: bonusAmount, window: null });

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_card",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id }
        })
      );

      expect(outcome.creditsAdded).toEqual({
        userId: mockUser.id,
        transactionId: internalTransaction.id,
        source: "payment_intent",
        isAutoRecharge: false,
        paidAmountCents: amount,
        bonusAmountCents: bonusAmount,
        stripeCustomerId: mockUser.stripeCustomerId,
        stripePaymentIntentId: "pi_card"
      });
    });

    it("returns the credits added by an auto recharge as automatic", async () => {
      const { service, userRepository, stripeTransactionRepository } = setup();
      const mockUser = createTestUser();
      const amount = 5000;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-auto", type: "payment_intent", status: "created", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_auto",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: internalTransaction.id, auto_recharge: "true" }
        })
      );

      expect(outcome.creditsAdded).toEqual({
        userId: mockUser.id,
        transactionId: internalTransaction.id,
        source: "payment_intent",
        isAutoRecharge: true,
        paidAmountCents: amount,
        bonusAmountCents: 0,
        stripeCustomerId: mockUser.stripeCustomerId,
        stripePaymentIntentId: "pi_auto"
      });
    });

    it("does not return credits added when the transaction was already settled", async () => {
      const { service, userRepository, stripeTransactionRepository } = setup();
      const mockUser = createTestUser();
      const amount = 5000;
      const settledTransaction = generateDatabaseStripeTransaction({ id: "tx-settled", type: "payment_intent", status: "succeeded", amount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findById.mockResolvedValue(settledTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(settledTransaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_settled",
          customer: mockUser.stripeCustomerId,
          amount,
          amount_received: amount,
          metadata: { internal_transaction_id: settledTransaction.id }
        })
      );

      expect(outcome.creditsAdded).toBeUndefined();
    });
  });

  describe("settleInvoice", () => {
    it.each(["coupon_claim", "manual_credit"] as const)("returns the credits added by a matched %s invoice", async type => {
      const { service, userRepository, stripeTransactionRepository } = setup();
      const mockUser = createTestUser();
      const invoiceId = `in_${type}`;
      const amount = 2000;
      const transaction = generateDatabaseStripeTransaction({ id: `tx-${type}`, type, status: "pending", amount, stripeInvoiceId: invoiceId });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      const outcome = await service.settleInvoice(createInvoicePaidEvent({ id: invoiceId, customer: mockUser.stripeCustomerId, amount_paid: 0 }));

      expect(outcome.creditsAdded).toEqual({
        userId: mockUser.id,
        transactionId: transaction.id,
        source: type,
        isAutoRecharge: false,
        paidAmountCents: amount,
        bonusAmountCents: 0,
        stripeCustomerId: mockUser.stripeCustomerId,
        stripeInvoiceId: invoiceId
      });
    });

    it.each(["coupon_claim", "manual_credit"] as const)("does not queue an affiliate commission sync for a %s invoice", async type => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();
      const invoiceId = `in_${type}`;
      const transaction = generateDatabaseStripeTransaction({ type, status: "pending", stripeInvoiceId: invoiceId });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.settleInvoice(createInvoicePaidEvent({ id: invoiceId, customer: mockUser.stripeCustomerId, amount_paid: 0 }));

      expect(refillService.topUpWallet).toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("tops up wallet using transaction amount (not invoice amount_paid which may be 0 for discounted invoices)", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, stripe } = setup();
      const mockUser = createTestUser();
      const invoiceId = "in_123";
      const chargeId = "ch_456";
      const paymentIntentId = "pi_789";
      const transactionAmount = 5000;
      const internalTransaction = generateDatabaseStripeTransaction({
        id: "tx-inv-1",
        status: "pending",
        type: "coupon_claim",
        amount: transactionAmount,
        stripeInvoiceId: invoiceId
      });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);
      vi.spyOn(stripe.charges, "retrieve").mockResolvedValue(
        mock<Stripe.Response<Stripe.Charge>>({
          id: chargeId,
          payment_method_details: { card: { brand: "mastercard", last4: "5555" } },
          receipt_url: "https://receipt.stripe.com/inv"
        })
      );

      const event = createInvoicePaymentSucceededEvent({
        id: invoiceId,
        customer: mockUser.stripeCustomerId,
        amount_paid: 0,
        payments: {
          object: "list",
          data: [{ payment: { charge: chargeId, payment_intent: paymentIntentId, type: "payment_intent" } } as Stripe.InvoicePayment],
          has_more: false,
          url: ""
        }
      });

      await service.settleInvoice(event);

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: mockUser.stripeCustomerId });
      expect(stripeTransactionRepository.findByInvoiceId).toHaveBeenCalledWith(invoiceId);
      expect(stripe.charges.retrieve).toHaveBeenCalledWith(chargeId);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(internalTransaction.id, {
        status: "succeeded",
        stripeChargeId: chargeId,
        paymentMethodType: undefined,
        cardBrand: "mastercard",
        cardLast4: "5555",
        receiptUrl: "https://receipt.stripe.com/inv",
        stripePaymentIntentId: paymentIntentId
      });
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        transactionAmount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: {
            currency: internalTransaction.currency,
            cardBrand: "mastercard",
            paymentMethodType: undefined,
            transactionId: internalTransaction.id,
            source: "coupon_claim",
            isAutoRecharge: false
          }
        }
      );
    });

    it("returns early when customer ID is missing", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "pending", type: "coupon_claim" }));

      await service.settleInvoice(createInvoicePaymentSucceededEvent({ id: "in_123", customer: null, amount_paid: 0 }));

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("returns early when user is not found", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "pending", type: "coupon_claim" }));
      userRepository.findOneBy.mockResolvedValue(undefined);

      await service.settleInvoice(createInvoicePaymentSucceededEvent({ id: "in_123", customer: "cus_unknown", amount_paid: 0 }));

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_unknown" });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("returns early when transaction is not found", async () => {
      const { service, stripeTransactionRepository, refillService } = setup();
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(undefined);

      await service.settleInvoice(createInvoicePaymentSucceededEvent({ id: "in_no_match", customer: "cus_123", amount_paid: 0 }));

      expect(stripeTransactionRepository.findByInvoiceId).toHaveBeenCalledWith("in_no_match");
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("leaves alone the paid invoice issued for an already credited card payment", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, logger } = setup();
      const mockUser = createTestUser();
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeInvoiceId: "in_card" });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);

      const outcome = await service.settleInvoice(
        createInvoicePaidEvent({ id: "in_card", customer: mockUser.stripeCustomerId, amount_paid: transaction.amount })
      );

      expect(outcome).toEqual({});
      expect(stripeTransactionRepository.findOneByAndLock).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "INVOICE_OF_SETTLED_CARD_PAYMENT", invoiceId: "in_card", transactionId: transaction.id });
    });

    it("queues no card payment invoice when a coupon claim's invoice settles", async () => {
      const { service, userRepository, stripeTransactionRepository, domainEventsService, featureFlagsService } = setup();
      const mockUser = createTestUser();
      const transaction = generateDatabaseStripeTransaction({ type: "coupon_claim", status: "pending", stripeInvoiceId: "in_coupon" });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      featureFlagsService.isEnabled.mockReturnValue(true);

      await service.settleInvoice(createInvoicePaidEvent({ id: "in_coupon", customer: mockUser.stripeCustomerId, amount_paid: 0 }));

      expect(domainEventsService.publish).not.toHaveBeenCalledWith(expect.any(IssueCardPaymentInvoiceCommand));
    });

    it("returns early when already processed (idempotency)", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-inv-2", status: "succeeded", type: "coupon_claim" });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      await service.settleInvoice(createInvoicePaymentSucceededEvent({ id: "in_123", customer: mockUser.stripeCustomerId, amount_paid: 0 }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("handles invoice without payments array gracefully", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const transactionAmount = 3000;
      const internalTransaction = generateDatabaseStripeTransaction({ id: "tx-inv-3", status: "pending", type: "coupon_claim", amount: transactionAmount });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(internalTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(internalTransaction);

      await service.settleInvoice(createInvoicePaymentSucceededEvent({ id: "in_123", customer: mockUser.stripeCustomerId, amount_paid: 0 }));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(internalTransaction.id, {
        status: "succeeded",
        stripeChargeId: undefined,
        paymentMethodType: undefined,
        cardBrand: undefined,
        cardLast4: undefined,
        receiptUrl: undefined,
        stripePaymentIntentId: undefined
      });
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        transactionAmount,
        { userId: mockUser.id, organizationId: internalTransaction.organizationId },
        {
          endTrial: undefined,
          payment: {
            currency: internalTransaction.currency,
            cardBrand: undefined,
            paymentMethodType: undefined,
            transactionId: internalTransaction.id,
            source: "coupon_claim",
            isAutoRecharge: false
          }
        }
      );
    });

    it("tops up the wallet with endTrial false for a matched manual_credit invoice transaction", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const invoiceId = "in_manual_1";
      const amount = 50000;
      const transaction = generateDatabaseStripeTransaction({
        id: "tx-manual-1",
        type: "manual_credit",
        status: "pending",
        amount,
        stripeInvoiceId: invoiceId
      });

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.settleInvoice(createInvoicePaidEvent({ id: invoiceId, customer: mockUser.stripeCustomerId, amount_paid: amount }));

      expect(stripeTransactionRepository.findByInvoiceId).toHaveBeenCalledWith(invoiceId);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, expect.objectContaining({ status: "succeeded" }));
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        {
          endTrial: false,
          payment: {
            currency: transaction.currency,
            cardBrand: undefined,
            paymentMethodType: undefined,
            transactionId: transaction.id,
            source: "manual_credit",
            isAutoRecharge: false
          }
        }
      );
    });

    it("credits only once when invoice.paid and invoice.payment_succeeded both fire for the same manual_credit invoice", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, domainEventsService } = setup();
      const mockUser = createTestUser();
      const invoiceId = "in_manual_dual";
      const amount = 50000;
      const pendingTransaction = generateDatabaseStripeTransaction({
        id: "tx-manual-dual",
        type: "manual_credit",
        status: "pending",
        amount,
        stripeInvoiceId: invoiceId
      });
      const succeededTransaction = { ...pendingTransaction, status: "succeeded" as const };

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(pendingTransaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValueOnce(pendingTransaction).mockResolvedValueOnce(succeededTransaction);

      const invoice = { id: invoiceId, customer: mockUser.stripeCustomerId, amount_paid: amount };
      await service.settleInvoice(createInvoicePaidEvent(invoice));
      await service.settleInvoice(createInvoicePaymentSucceededEvent(invoice));

      expect(refillService.topUpWallet).toHaveBeenCalledTimes(1);
      expect(domainEventsService.publish).toHaveBeenCalledTimes(1);
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        amount,
        { userId: mockUser.id, organizationId: pendingTransaction.organizationId },
        {
          endTrial: false,
          payment: {
            currency: pendingTransaction.currency,
            cardBrand: undefined,
            paymentMethodType: undefined,
            transactionId: pendingTransaction.id,
            source: "manual_credit",
            isAutoRecharge: false
          }
        }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledTimes(1);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(pendingTransaction.id, expect.objectContaining({ status: "succeeded" }));
    });
  });

  describe("failPaymentIntent", () => {
    it("updates transaction status to failed with error message", async () => {
      const { service, stripeTransactionRepository } = setup();
      const errorMessage = "Your card was declined.";

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          last_payment_error: { type: "card_error", message: errorMessage } as Stripe.PaymentIntent.LastPaymentError
        })
      );

      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_123", { status: "failed", errorMessage });
    });

    it("uses default error message when none provided", async () => {
      const { service, stripeTransactionRepository } = setup();

      await service.failPaymentIntent(createPaymentIntentFailedEvent({ id: "pi_123", last_payment_error: null }));

      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_123", {
        status: "failed",
        errorMessage: "Payment failed"
      });
    });

    it("reports a declined top-up to analytics under the paying user, once per Stripe event", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      const transaction = generateDatabaseStripeTransaction({ amount: 2500 });
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      const event = createPaymentIntentFailedEvent({
        id: "pi_123",
        amount: 2500,
        currency: "usd",
        metadata: { internal_transaction_id: transaction.id },
        last_payment_error: createCardDecline()
      });

      await service.failPaymentIntent(event);

      expect(stripeTransactionRepository.findById).toHaveBeenCalledWith(transaction.id);
      expect(analyticsService.track).toHaveBeenCalledWith(
        transaction.userId,
        "balance_top_up_failed",
        {
          amount_cents: 2500,
          amount_usd: 25,
          currency: "usd",
          error_code: "card_declined",
          decline_code: "insufficient_funds",
          payment_method_type: "card",
          card_brand: "visa",
          transaction_id: transaction.id,
          auto_recharge: false
        },
        { insertId: event.id }
      );
    });

    it("reports a declined automatic recharge as one", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      const transaction = generateDatabaseStripeTransaction();
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          metadata: { internal_transaction_id: transaction.id, auto_recharge: "true" },
          last_payment_error: createCardDecline()
        })
      );

      expect(analyticsService.track).toHaveBeenCalledWith(
        transaction.userId,
        "balance_top_up_failed",
        expect.objectContaining({ auto_recharge: true }),
        expect.anything()
      );
    });

    it("reports a failed top-up that Stripe gives no error for", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      const transaction = generateDatabaseStripeTransaction();
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({ id: "pi_123", metadata: { internal_transaction_id: transaction.id }, last_payment_error: null })
      );

      expect(analyticsService.track).toHaveBeenCalledWith(
        transaction.userId,
        "balance_top_up_failed",
        expect.objectContaining({ error_code: undefined, decline_code: undefined, payment_method_type: undefined, card_brand: undefined }),
        expect.anything()
      );
    });

    it("reports a failed top-up whose error names no payment method", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      const transaction = generateDatabaseStripeTransaction();
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          metadata: { internal_transaction_id: transaction.id },
          last_payment_error: mock<Stripe.PaymentIntent.LastPaymentError>({
            type: "card_error",
            code: "processing_error",
            decline_code: undefined,
            message: "An error occurred while processing your card.",
            payment_method: undefined
          })
        })
      );

      expect(analyticsService.track).toHaveBeenCalledWith(
        transaction.userId,
        "balance_top_up_failed",
        expect.objectContaining({ error_code: "processing_error", payment_method_type: undefined, card_brand: undefined }),
        expect.anything()
      );
    });

    it("logs the failure with the paying user and the decline reason", async () => {
      const { service, stripeTransactionRepository, logger } = setup();
      const transaction = generateDatabaseStripeTransaction();
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          metadata: { internal_transaction_id: transaction.id },
          last_payment_error: createCardDecline()
        })
      );

      expect(logger.warn).toHaveBeenCalledWith({
        event: "PAYMENT_INTENT_FAILED",
        paymentIntentId: "pi_123",
        transactionId: transaction.id,
        userId: transaction.userId,
        errorMessage: "Your card has insufficient funds.",
        errorCode: "card_declined",
        declineCode: "insufficient_funds"
      });
    });

    it("does not report a declined team top-up whose member has deleted their account", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      const transaction = generateDatabaseStripeTransaction({ amount: 2500, userId: null, organizationId: faker.string.uuid() });
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          amount: 2500,
          currency: "usd",
          metadata: { internal_transaction_id: transaction.id },
          last_payment_error: createCardDecline()
        })
      );

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("does not report an intent that no top-up created", async () => {
      const { service, stripeTransactionRepository, analyticsService, logger } = setup();

      await service.failPaymentIntent(createPaymentIntentFailedEvent({ id: "pi_123", last_payment_error: createCardDecline() }));

      expect(stripeTransactionRepository.findById).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "PAYMENT_INTENT_FAILED", transactionId: undefined, userId: undefined }));
    });

    it("does not report a top-up whose transaction is gone", async () => {
      const { service, stripeTransactionRepository, analyticsService } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(undefined);

      await service.failPaymentIntent(
        createPaymentIntentFailedEvent({
          id: "pi_123",
          metadata: { internal_transaction_id: faker.string.uuid() },
          last_payment_error: createCardDecline()
        })
      );

      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  describe("cancelPaymentIntent", () => {
    it("updates transaction status to canceled", async () => {
      const { service, stripeTransactionRepository } = setup();

      await service.cancelPaymentIntent(createPaymentIntentCanceledEvent({ id: "pi_123" }));

      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_123", { status: "canceled" });
    });
  });

  describe("when a team organization paid", () => {
    it("credits the team named on the transaction for the member who bought, resolving the team's customer first", async () => {
      const { service, userRepository, organizationRepository, stripeTransactionRepository, refillService, stripe, domainEventsService, toppedUpWallet } =
        setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const buyerId = faker.string.uuid();
      const transaction = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "created",
        amount: 5000,
        userId: buyerId,
        organizationId: team.id
      });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      vi.spyOn(stripe.charges, "retrieve").mockResolvedValue(mock<Stripe.Response<Stripe.Charge>>({ id: "ch_team" }));

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_team",
          customer: "cus_team",
          amount: 5000,
          amount_received: 5000,
          latest_charge: "ch_team",
          metadata: { internal_transaction_id: transaction.id }
        })
      );

      expect(organizationRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_team", type: "team" });
      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).toHaveBeenCalledWith(5000, { userId: buyerId, organizationId: team.id, team }, expect.anything());
      expect(domainEventsService.publish).toHaveBeenCalledWith(expect.any(FundDrainingDeploymentsCommand), expect.anything());
      expect(outcome.creditsAdded).toMatchObject({ userId: buyerId, stripeCustomerId: "cus_team" });
      expect(toppedUpWallet).toBeDefined();
    });

    it("debits the team named on the transaction for a refund, whoever the buyer belongs to now", async () => {
      const { service, organizationRepository, stripeTransactionRepository, refillService } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const buyerId = faker.string.uuid();
      const transaction = generateDatabaseStripeTransaction({ status: "succeeded", amount: 5000, amountRefunded: 0, userId: buyerId, organizationId: team.id });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_team", customer: "cus_team", amount_refunded: 5000, refunded: true }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        5000,
        { userId: buyerId, organizationId: team.id, team },
        { currency: transaction.currency, transactionId: transaction.id, refundedBefore: 0, refundedAfter: 5000 }
      );
    });

    it("credits the team for a late charge of a member who has deleted their account, attributing it to no one", async () => {
      const { service, organizationRepository, stripeTransactionRepository, refillService, firstPurchaseBonusService, analyticsService, stripe } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "pending", amount: 5000, userId: null, organizationId: team.id });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: 500, window: null });
      vi.spyOn(stripe.charges, "retrieve").mockResolvedValue(mock<Stripe.Response<Stripe.Charge>>({ id: "ch_team" }));

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_team",
          customer: "cus_team",
          amount: 5000,
          amount_received: 5000,
          latest_charge: "ch_team",
          metadata: { internal_transaction_id: transaction.id, [AUTO_RECHARGE_METADATA_KEY]: "true" }
        })
      );

      expect(refillService.topUpWallet).toHaveBeenCalledWith(5500, { userId: null, organizationId: team.id, team }, expect.anything());
      expect(firstPurchaseBonusService.trackBonusGranted).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(outcome.bonusGrant).toBeUndefined();
      expect(outcome.autoRecharge).toMatchObject({ userId: null, transactionId: transaction.id });
      expect(outcome.creditsAdded).toMatchObject({ userId: null, transactionId: transaction.id, stripeCustomerId: "cus_team" });
    });

    it("attributes a team's charge to the member the locked row names when that member's account is deleted in between", async () => {
      const { service, organizationRepository, stripeTransactionRepository, refillService, stripe } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const readBeforeLock = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "pending",
        amount: 5000,
        userId: faker.string.uuid(),
        organizationId: team.id
      });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findById.mockResolvedValue(readBeforeLock);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue({ ...readBeforeLock, userId: null });
      vi.spyOn(stripe.charges, "retrieve").mockResolvedValue(mock<Stripe.Response<Stripe.Charge>>({ id: "ch_team" }));

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: "pi_team",
          customer: "cus_team",
          amount: 5000,
          amount_received: 5000,
          latest_charge: "ch_team",
          metadata: { internal_transaction_id: readBeforeLock.id }
        })
      );

      expect(refillService.topUpWallet).toHaveBeenCalledWith(5000, { userId: null, organizationId: team.id, team }, expect.anything());
      expect(outcome.creditsAdded).toMatchObject({ userId: null });
    });

    it("debits the team for a refund of a member who has deleted their account", async () => {
      const { service, organizationRepository, stripeTransactionRepository, refillService } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const transaction = generateDatabaseStripeTransaction({ status: "succeeded", amount: 5000, amountRefunded: 0, userId: null, organizationId: team.id });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_team", customer: "cus_team", amount_refunded: 5000, refunded: true }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        5000,
        { userId: null, organizationId: team.id, team },
        { currency: transaction.currency, transactionId: transaction.id, refundedBefore: 0, refundedAfter: 5000 }
      );
    });

    it("keeps resolving a customer created before team organizations paid through its user", async () => {
      const { service, userRepository, organizationRepository, personalOrganizationService, stripeTransactionRepository, refillService } = setup();
      const user = createTestUser();
      const personalOrganization = createOrganization({ type: "personal", createdByUserId: user.id });
      const transaction = generateDatabaseStripeTransaction({
        status: "succeeded",
        amountRefunded: 0,
        userId: user.id,
        organizationId: personalOrganization.id
      });
      organizationRepository.findOneBy.mockResolvedValue(undefined);
      personalOrganizationService.ensureForUser.mockResolvedValue(personalOrganization);
      userRepository.findOneBy.mockResolvedValue(user);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_1", customer: user.stripeCustomerId!, amount_refunded: 1000, refunded: false }));

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: user.stripeCustomerId });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(1000, { userId: user.id, organizationId: personalOrganization.id }, expect.anything());
    });
  });

  describe("when the Stripe customer and the transaction name different payers", () => {
    it("credits nobody for a team's charge recorded for another organization", async () => {
      const { service, organizationRepository, stripeTransactionRepository, refillService, logger } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team" });
      const otherTeam = createOrganization({ type: "team" });
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created", amount: 5000, organizationId: otherTeam.id });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(otherTeam);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({ id: "pi_team", customer: "cus_team", amount: 5000, metadata: { internal_transaction_id: transaction.id } })
      );

      expect(outcome).toEqual({});
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "PAYMENT_PAYER_MISMATCH", transactionId: transaction.id }));
    });

    it("debits no team wallet for a refund of a user's own customer", async () => {
      const { service, userRepository, organizationRepository, stripeTransactionRepository, refillService, logger } = setup();
      const user = createTestUser();
      const team = createOrganization({ type: "team" });
      const transaction = generateDatabaseStripeTransaction({ status: "succeeded", amountRefunded: 0, userId: user.id, organizationId: team.id });
      organizationRepository.findOneBy.mockResolvedValue(undefined);
      userRepository.findOneBy.mockResolvedValue(user);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_1", customer: user.stripeCustomerId!, amount_refunded: 1000, refunded: false }));

      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "PAYMENT_PAYER_MISMATCH", organizationId: team.id }));
    });
  });

  describe("when the paying team was deleted", () => {
    it("refunds a card payment none of whose credit landed and records it as refunded instead of crediting it", async () => {
      const { stripe, stripeTransactionRepository, refillService, paymentCreditService, logger, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      const refundsCreate = vi
        .spyOn(stripe.refunds, "create")
        .mockResolvedValue(mock<Stripe.Response<Stripe.Refund>>({ id: "re_team", amount: 5000, status: "succeeded" }));

      const { outcome, transaction, team } = await settleDeletedTeamPayment({ paymentIntentId: "pi_team" });

      expect(outcome).toEqual({});
      expect(paymentCreditService.hasLanded).toHaveBeenCalledWith(transaction.id);
      expect(refundsCreate).toHaveBeenCalledWith(
        { payment_intent: "pi_team", metadata: { internal_transaction_id: transaction.id } },
        { idempotencyKey: "deleted-team-payment-refund:pi_team" }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, {
        status: "refunded",
        amountRefunded: 5000,
        stripePaymentIntentId: "pi_team"
      });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "DELETED_TEAM_PAYMENT_REFUNDED",
        transactionId: transaction.id,
        organizationId: team.id,
        paymentIntentId: "pi_team",
        refundId: "re_team",
        refundStatus: "succeeded",
        amountRefunded: 5000
      });
    });

    it("refunds the payment once when Stripe delivers its success twice at the same time", async () => {
      const { service, stripe, persistedTransactions, organizationRepository, paymentCreditService } = setup({ persistTransactions: true });
      const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
      const { organization: team, user: owner } = await seedOrganizationWithOwner({
        stripeCustomerId: `cus_${faker.string.alphanumeric(14)}`,
        deletedAt: new Date()
      });
      const purchase = await persistedTransactions.create({
        userId: owner.id,
        organizationId: team.id,
        type: "payment_intent",
        status: "created",
        amount: 5000,
        stripePaymentIntentId: paymentIntentId
      });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      paymentCreditService.hasLanded.mockResolvedValue(false);
      const refundsCreate = vi
        .spyOn(stripe.refunds, "create")
        .mockResolvedValue(mock<Stripe.Response<Stripe.Refund>>({ id: "re_team", amount: 5000, status: "succeeded" }));
      const success = createPaymentIntentSucceededEvent({
        id: paymentIntentId,
        customer: team.stripeCustomerId!,
        amount: 5000,
        amount_received: 5000,
        metadata: { internal_transaction_id: purchase.id }
      });

      await Promise.all([service.settlePaymentIntent(success), service.settlePaymentIntent(success)]);

      expect(refundsCreate).toHaveBeenCalledTimes(1);
      expect(await persistedTransactions.findById(purchase.id)).toMatchObject({ status: "refunded", amountRefunded: 5000 });
    });

    it.each(["succeeded", "refunded"] as const)("refunds nothing for a payment already %s", async status => {
      const { stripe, stripeTransactionRepository, paymentCreditService, settleDeletedTeamPayment } = setup();
      const refundsCreate = vi.spyOn(stripe.refunds, "create");

      await settleDeletedTeamPayment({ paymentIntentId: "pi_team", lockedStatus: status });

      expect(paymentCreditService.hasLanded).not.toHaveBeenCalled();
      expect(refundsCreate).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
    });

    it("refunds nothing for a payment whose row is gone by the time it is locked", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, settleDeletedTeamPayment } = setup();
      const refundsCreate = vi.spyOn(stripe.refunds, "create");

      await settleDeletedTeamPayment({ paymentIntentId: "pi_team", lockedStatus: null });

      expect(paymentCreditService.hasLanded).not.toHaveBeenCalled();
      expect(refundsCreate).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
    });

    it("refuses without refunding a payment whose credit landed before the team was deleted", async () => {
      const { stripe, stripeTransactionRepository, refillService, paymentCreditService, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(true);
      const refundsCreate = vi.spyOn(stripe.refunds, "create");

      await expect(settleDeletedTeamPayment({ paymentIntentId: "pi_team" })).rejects.toMatchObject({ status: 409, errorCode: "organization_deleted" });

      expect(refundsCreate).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("refuses without refunding a payment whose credit may still land", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, settleDeletedTeamPayment } = setup();
      const undecided = createError(503, "The payment's credit may still be landing", { errorCode: "payment_credit_undecided" });
      paymentCreditService.hasLanded.mockRejectedValue(undecided);
      const refundsCreate = vi.spyOn(stripe.refunds, "create");

      await expect(settleDeletedTeamPayment({ paymentIntentId: "pi_team" })).rejects.toBe(undecided);

      expect(refundsCreate).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
    });

    it("records a refund Stripe still has pending and reports it for a later check", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, logger, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      vi.spyOn(stripe.refunds, "create").mockResolvedValue(mock<Stripe.Response<Stripe.Refund>>({ id: "re_team", amount: 5000, status: "pending" }));

      const { transaction } = await settleDeletedTeamPayment({ paymentIntentId: "pi_team" });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, {
        status: "refunded",
        amountRefunded: 5000,
        stripePaymentIntentId: "pi_team"
      });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DELETED_TEAM_PAYMENT_REFUND_PENDING", transactionId: transaction.id, refundId: "re_team", refundStatus: "pending" })
      );
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DELETED_TEAM_PAYMENT_REFUNDED" }));
    });

    it.each(["failed", "canceled"])("refuses the delivery so Stripe retries it when the refund is %s straight away", async refundStatus => {
      const { stripe, stripeTransactionRepository, paymentCreditService, logger, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      vi.spyOn(stripe.refunds, "create").mockResolvedValue(
        mock<Stripe.Response<Stripe.Refund>>({ id: "re_team", amount: 5000, status: refundStatus, failure_reason: "unknown" })
      );

      await expect(settleDeletedTeamPayment({ paymentIntentId: "pi_team" })).rejects.toMatchObject({ status: 502, errorCode: "refund_failed" });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DELETED_TEAM_PAYMENT_REFUND_FAILED", refundId: "re_team", refundStatus, failureReason: "unknown" })
      );
    });

    it("records a payment Stripe already refunded in full and acknowledges its success", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, logger, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      vi.spyOn(stripe.refunds, "create").mockRejectedValue(chargeAlreadyRefundedError());
      const refundsList = vi.spyOn(stripe.refunds, "list").mockResolvedValue(
        refundListOf([
          { amount: 3000, status: "succeeded" },
          { amount: 2000, status: "succeeded" },
          { amount: 5000, status: "failed" }
        ])
      );

      const { outcome, transaction, team } = await settleDeletedTeamPayment({ paymentIntentId: "pi_team" });

      expect(outcome).toEqual({});
      expect(refundsList).toHaveBeenCalledWith({ payment_intent: "pi_team", limit: 100 });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, {
        status: "refunded",
        amountRefunded: 5000,
        stripePaymentIntentId: "pi_team"
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "DELETED_TEAM_PAYMENT_ALREADY_REFUNDED",
        transactionId: transaction.id,
        organizationId: team.id,
        paymentIntentId: "pi_team",
        amountRefunded: 5000,
        paymentAmount: 5000
      });
    });

    it("keeps refusing a payment Stripe refunded only in part, counting a pending refund as not refunded yet", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, logger, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      vi.spyOn(stripe.refunds, "create").mockRejectedValue(chargeAlreadyRefundedError());
      vi.spyOn(stripe.refunds, "list").mockResolvedValue(
        refundListOf([
          { amount: 2000, status: "succeeded" },
          { amount: 3000, status: "pending" }
        ])
      );

      await expect(settleDeletedTeamPayment({ paymentIntentId: "pi_team" })).rejects.toMatchObject({ status: 409, errorCode: "payment_partly_refunded" });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: "DELETED_TEAM_PAYMENT_PARTLY_REFUNDED", amountRefunded: 2000, paymentAmount: 5000 })
      );
    });

    it("passes on any other refusal of the refund without looking up earlier refunds", async () => {
      const { stripe, stripeTransactionRepository, paymentCreditService, settleDeletedTeamPayment } = setup();
      paymentCreditService.hasLanded.mockResolvedValue(false);
      const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Service unavailable" });
      vi.spyOn(stripe.refunds, "create").mockRejectedValue(outage);
      const refundsList = vi.spyOn(stripe.refunds, "list");

      await expect(settleDeletedTeamPayment({ paymentIntentId: "pi_team" })).rejects.toBe(outage);

      expect(refundsList).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
    });

    it("leaves a credit settled through an invoice to the refusal of the team's wallet instead of refunding it", async () => {
      const { service, stripe, organizationRepository, stripeTransactionRepository, refillService, paymentCreditService } = setup();
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team", deletedAt: new Date() });
      const transaction = generateDatabaseStripeTransaction({ type: "coupon_claim", status: "pending", organizationId: team.id, stripeInvoiceId: "in_team" });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findByInvoiceId.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      const refundsCreate = vi.spyOn(stripe.refunds, "create");

      await service.settleInvoice(
        createInvoicePaymentSucceededEvent({
          id: "in_team",
          customer: "cus_team",
          payments: {
            object: "list",
            data: [{ payment: { payment_intent: "pi_invoice", type: "payment_intent" } } as Stripe.InvoicePayment],
            has_more: false,
            url: ""
          }
        })
      );

      expect(refundsCreate).not.toHaveBeenCalled();
      expect(paymentCreditService.hasLanded).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).toHaveBeenCalled();
    });
  });

  describe("refundCharge", () => {
    it("reduces wallet balance and updates transaction on full refund", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const chargeId = "ch_123";
      const transactionId = "tx-123";

      userRepository.findOneBy.mockResolvedValue(mockUser);
      const transaction = generateDatabaseStripeTransaction({ id: transactionId, status: "succeeded", amountRefunded: 0 });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      refillService.reduceWalletBalance.mockResolvedValue({ shortfallCents: 0 });

      await service.refundCharge(createChargeRefundedEvent({ id: chargeId, customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true }));

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: mockUser.stripeCustomerId });
      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: chargeId }, { strength: "no key update" });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transactionId, { amountRefunded: 5000, status: "refunded" });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        5000,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        { currency: "usd", transactionId, refundedBefore: 0, refundedAfter: 5000 }
      );
    });

    it("calculates refund delta correctly for partial refunds", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const transactionId = "tx-123";

      userRepository.findOneBy.mockResolvedValue(mockUser);
      const transaction = generateDatabaseStripeTransaction({ id: transactionId, status: "succeeded", amountRefunded: 3000 });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);
      refillService.reduceWalletBalance.mockResolvedValue({ shortfallCents: 0 });

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 8000, refunded: false }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        5000,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        { currency: "usd", transactionId, refundedBefore: 3000, refundedAfter: 8000 }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transactionId, { amountRefunded: 8000 });
    });

    it("handles duplicate webhook delivery idempotently", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx-123", status: "succeeded", amountRefunded: 5000 })
      );

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("queues the affiliate commission sync of a refunded card payment", async () => {
      const { service, userRepository, stripeTransactionRepository, jobQueueService } = setup();
      const mockUser = createTestUser();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", amount: 10000, amountRefunded: 0 });
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 4000, refunded: false }));

      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "refund" }));
    });

    it("debits nothing when the affiliate commission sync cannot be queued, so the retried webhook debits the payer only once", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();
      const error = new Error("Queue SyncAffiliateCommission does not exist");
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded" }));
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(
        service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 4000, refunded: false }))
      ).rejects.toBe(error);

      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("does not queue an affiliate commission sync for a refunded coupon_claim charge", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(generateDatabaseStripeTransaction({ type: "coupon_claim", status: "succeeded" }));

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 4000, refunded: false }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("returns early when customer ID is missing", async () => {
      const { service, userRepository, refillService } = setup();

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: null, amount_refunded: 5000, refunded: true }));

      expect(userRepository.findOneBy).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("moves no balance when the payer is not found and queues the reversal of the commission earned on the charge", async () => {
      const { service, userRepository, refillService, jobQueueService, logger } = setup();
      userRepository.findOneBy.mockResolvedValue(undefined);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: "cus_unknown", amount: 10000, amount_refunded: 4000, refunded: false }));

      expect(userRepository.findOneBy).toHaveBeenCalledWith({ stripeCustomerId: "cus_unknown" });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith({ event: "CHARGE_REFUNDED_USER_NOT_FOUND", customerId: "cus_unknown", chargeId: "ch_123" });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(
        new ReverseDeletedPaymentCommission({ stripeChargeId: "ch_123", reversal: { reason: "refund", amount: 10000, amountRefunded: 4000 } })
      );
    });

    it("returns early when transaction is not found", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true }));

      expect(stripeTransactionRepository.findByPaymentIntentId).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it.each([
      { case: "no payment holds its intent", payment: undefined },
      {
        case: "its payment was credited under another charge",
        payment: generateDatabaseStripeTransaction({ status: "succeeded", stripeChargeId: "ch_other" })
      },
      { case: "its payment was already refunded", payment: generateDatabaseStripeTransaction({ status: "refunded", stripeChargeId: "ch_other" }) }
    ])("acknowledges a refund of an unknown charge when $case", async ({ payment }) => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(payment);

      await service.refundCharge(
        createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true, payment_intent: "pi_123" })
      );

      expect(stripeTransactionRepository.findByPaymentIntentId).toHaveBeenCalledWith("pi_123");
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("refuses a refund whose payment was credited under the same charge after the refund looked it up", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "succeeded", stripeChargeId: "ch_123" }));

      await expect(
        service.refundCharge(
          createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true, payment_intent: "pi_123" })
        )
      ).rejects.toMatchObject({ status: 409, errorCode: REFUND_BEFORE_CREDIT_ERROR_CODE });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("refuses a refund that arrives before its payment is credited, then takes the credit back once it is", async () => {
      const { service, persistedTransactions, settlePersisted, userRepository, refillService } = setup({ persistTransactions: true });
      const person = await seedUser();
      const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
      const chargeId = `ch_${faker.string.alphanumeric(24)}`;
      const purchase = await persistedTransactions.create({
        userId: person.id,
        organizationId: await seedPersonalOrganizationIdOf(person.id),
        type: "payment_intent",
        status: "requires_action",
        amount: 2000,
        stripePaymentIntentId: paymentIntentId
      });
      userRepository.findOneBy.mockResolvedValue(person);
      const refund = createChargeRefundedEvent({ id: chargeId, customer: "cus_123", amount_refunded: 2000, refunded: true, payment_intent: paymentIntentId });

      await expect(service.refundCharge(refund)).rejects.toMatchObject({ status: 409, errorCode: REFUND_BEFORE_CREDIT_ERROR_CODE });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();

      await settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });
      await service.refundCharge(refund);

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(2000, expect.objectContaining({ userId: person.id }), {
        currency: "usd",
        transactionId: purchase.id,
        refundedBefore: 0,
        refundedAfter: 2000
      });
      expect(await persistedTransactions.findById(purchase.id)).toMatchObject({ status: "refunded", amountRefunded: 2000 });
    });

    it("returns early when transaction is not in succeeded state", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService, jobQueueService } = setup();
      const mockUser = createTestUser();

      userRepository.findOneBy.mockResolvedValue(mockUser);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(generateDatabaseStripeTransaction({ id: "tx-123", status: "failed" }));

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 5000, refunded: true }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("claws back the first-purchase bonus on top of a full refund", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const transactionId = "tx-123";

      userRepository.findOneBy.mockResolvedValue(mockUser);
      const transaction = generateDatabaseStripeTransaction({ id: transactionId, status: "succeeded", amount: 10000, amountRefunded: 0, bonusAmount: 1000 });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 10000, refunded: true }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        11000,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        { currency: "usd", transactionId, refundedBefore: 0, refundedAfter: 10000 }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transactionId, { amountRefunded: 10000, status: "refunded" });
    });

    it("does not claw back the bonus again when the transaction is already refunded", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const transactionId = "tx-123";

      userRepository.findOneBy.mockResolvedValue(mockUser);
      const transaction = generateDatabaseStripeTransaction({ id: transactionId, status: "refunded", amount: 10000, amountRefunded: 9000, bonusAmount: 1000 });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 10000, refunded: true }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        1000,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        { currency: "usd", transactionId, refundedBefore: 9000, refundedAfter: 10000 }
      );
    });

    it("leaves the bonus untouched on partial refunds", async () => {
      const { service, userRepository, stripeTransactionRepository, refillService } = setup();
      const mockUser = createTestUser();
      const transactionId = "tx-123";

      userRepository.findOneBy.mockResolvedValue(mockUser);
      const transaction = generateDatabaseStripeTransaction({ id: transactionId, status: "succeeded", amount: 10000, amountRefunded: 0, bonusAmount: 1000 });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.refundCharge(createChargeRefundedEvent({ id: "ch_123", customer: mockUser.stripeCustomerId!, amount_refunded: 4000, refunded: false }));

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        4000,
        { userId: mockUser.id, organizationId: transaction.organizationId },
        { currency: "usd", transactionId, refundedBefore: 0, refundedAfter: 4000 }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transactionId, { amountRefunded: 4000 });
    });
  });

  describe("when a small card payment settles on a personal account", () => {
    it("opens the bonus window for 7 days after the account's first card payment", async () => {
      const { persistedTransactions, settlePersisted } = setup({ persistTransactions: true });
      const person = await seedUser();
      const purchase = await persistedTransactions.create({
        userId: person.id,
        organizationId: await seedPersonalOrganizationIdOf(person.id),
        type: "payment_intent",
        status: "pending",
        amount: 2000
      });

      const { bonusWindowOpened } = await settlePersisted(purchase);

      expect(bonusWindowOpened).toEqual({ userId: person.id, reason: "small_first_purchase", closesAt: addDays(purchase.createdAt, 7).toISOString() });
    });

    it("opens no bonus window for a payment that follows the account's first card payment", async () => {
      const { persistedTransactions, settlePersisted } = setup({ persistTransactions: true });
      const person = await seedUser();
      await persistedTransactions.create({
        userId: person.id,
        organizationId: await seedPersonalOrganizationIdOf(person.id),
        type: "payment_intent",
        status: "succeeded",
        amount: 2000,
        createdAt: subDays(new Date(), 1)
      });
      const purchase = await persistedTransactions.create({
        userId: person.id,
        organizationId: await seedPersonalOrganizationIdOf(person.id),
        type: "payment_intent",
        status: "pending",
        amount: 2000
      });

      const { bonusWindowOpened } = await settlePersisted(purchase);

      expect(bonusWindowOpened).toBeUndefined();
    });
  });

  describe("when a failure or cancel of a credited payment arrives late", () => {
    type LateEvent = Pick<Stripe.PaymentIntent, "id" | "metadata">;

    it.each([
      { kind: "failure", report: (service: StripeTransactionService, event: LateEvent) => service.failPaymentIntent(createPaymentIntentFailedEvent(event)) },
      { kind: "cancel", report: (service: StripeTransactionService, event: LateEvent) => service.cancelPaymentIntent(createPaymentIntentCanceledEvent(event)) }
    ])("keeps the payment credited after a late $kind", async ({ report }) => {
      const { service, persistedTransactions, settlePersisted } = setup({ persistTransactions: true });
      const { purchase, paymentIntentId, chargeId } = await seedCardPurchase(persistedTransactions);
      await settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });

      await report(service, { id: paymentIntentId, metadata: { internal_transaction_id: purchase.id } });

      expect(await persistedTransactions.findById(purchase.id)).toMatchObject({ status: "succeeded", errorMessage: null, stripeChargeId: chargeId });
    });

    it("takes the credit back when the payment is refunded after a late failure", async () => {
      const { service, persistedTransactions, settlePersisted, refillService } = setup({ persistTransactions: true });
      const { person, purchase, paymentIntentId, chargeId } = await seedCardPurchase(persistedTransactions);
      await settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });
      await service.failPaymentIntent(createPaymentIntentFailedEvent({ id: paymentIntentId, metadata: { internal_transaction_id: purchase.id } }));

      await service.applyRefund({
        chargeId,
        amountRefunded: purchase.amount,
        fullyRefunded: true,
        customerOwner: { user: person, personalOrganizationId: purchase.organizationId }
      });

      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(purchase.amount, expect.objectContaining({ userId: person.id }), {
        currency: "usd",
        transactionId: purchase.id,
        refundedBefore: 0,
        refundedAfter: purchase.amount
      });
      expect(await persistedTransactions.findById(purchase.id)).toMatchObject({ status: "refunded", amountRefunded: purchase.amount });
    });

    it("credits the payment once when its success arrives again after a late failure", async () => {
      const { service, persistedTransactions, settlePersisted, refillService } = setup({ persistTransactions: true });
      const { purchase, paymentIntentId, chargeId } = await seedCardPurchase(persistedTransactions);
      await settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });
      await service.failPaymentIntent(createPaymentIntentFailedEvent({ id: paymentIntentId, metadata: { internal_transaction_id: purchase.id } }));

      const { settled } = await settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });

      expect(settled).toBe(false);
      expect(refillService.topUpWallet).toHaveBeenCalledTimes(1);
    });

    it("keeps the payment credited when its failure arrives while the credit is being granted", async () => {
      const { service, persistedTransactions, settlePersisted, refillService, toppedUpWallet } = setup({ persistTransactions: true });
      const { purchase, paymentIntentId, chargeId } = await seedCardPurchase(persistedTransactions);
      const grant = Promise.withResolvers<typeof toppedUpWallet>();
      refillService.topUpWallet.mockReturnValue(grant.promise);

      const settling = settlePersisted(purchase, { stripePaymentIntentId: paymentIntentId, chargeId });
      await vi.waitFor(() => expect(refillService.topUpWallet).toHaveBeenCalled());
      const failing = service.failPaymentIntent(createPaymentIntentFailedEvent({ id: paymentIntentId, metadata: { internal_transaction_id: purchase.id } }));
      await waitForLockWait('update "stripe_transactions"%');
      grant.resolve(toppedUpWallet);
      await Promise.all([settling, failing]);

      expect(await persistedTransactions.findById(purchase.id)).toMatchObject({ status: "succeeded", errorMessage: null });
    });

    async function seedCardPurchase(persistedTransactions: StripeTransactionRepository) {
      const person = await seedUser();
      const paymentIntentId = `pi_${faker.string.alphanumeric(24)}`;
      const purchase = await persistedTransactions.create({
        userId: person.id,
        organizationId: await seedPersonalOrganizationIdOf(person.id),
        type: "payment_intent",
        status: "requires_action",
        amount: 2000,
        stripePaymentIntentId: paymentIntentId
      });

      return { person, purchase, paymentIntentId, chargeId: `ch_${faker.string.alphanumeric(24)}` };
    }
  });

  describe("when the eligibility check lets a person's second bonus through", () => {
    it("grants one bonus and credits both payments when two of the person's purchases for different teams settle at once", async () => {
      const { service, persistedTransactions, persistedBonusService, refillService, logger } = setup({ persistTransactions: true });
      const person = await seedUser();
      const teams = await Promise.all([seedOrganizationWithOwner(), seedOrganizationWithOwner()]);
      const purchases = await Promise.all(
        teams.map(({ organization }) =>
          persistedTransactions.create({ userId: person.id, organizationId: organization.id, type: "payment_intent", status: "pending", amount: 10000 })
        )
      );
      vi.spyOn(persistedBonusService, "getEligibleBonusAmount").mockResolvedValue({ bonusCents: 1000, window: null });

      await Promise.all(
        purchases.map(purchase =>
          service.settleSucceededTransaction({
            transactionId: purchase.id,
            chargeId: `ch_${faker.string.alphanumeric(24)}`,
            paymentMethodType: "card",
            cardBrand: "visa",
            cardLast4: "4242",
            receiptUrl: undefined,
            stripePaymentIntentId: `pi_${faker.string.alphanumeric(24)}`,
            paymentAmount: purchase.amount,
            customerUserId: undefined,
            eventDescription: `payment_intent for ${purchase.id}`,
            isAutoRecharge: false
          })
        )
      );

      const settled = await Promise.all(purchases.map(purchase => persistedTransactions.findById(purchase.id)));
      expect(settled.map(purchase => purchase?.status)).toEqual(["succeeded", "succeeded"]);
      expect(settled.map(purchase => purchase?.bonusAmount ?? 0).sort((a, b) => a - b)).toEqual([0, 1000]);
      expect(refillService.topUpWallet.mock.calls.map(([amount]) => amount).sort((a, b) => a - b)).toEqual([10000, 11000]);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "FIRST_PURCHASE_BONUS_REFUSED", userId: person.id }));
    });
  });

  describe("recordDisputeOpened", () => {
    it("records the opened dispute on the card payment, leaving the payer's balance and the affiliate commission alone", async () => {
      const { service, stripeTransactionRepository, refillService, jobQueueService, logger } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeOpened(createChargeDisputeCreatedEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }));

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: "ch_123" });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, { disputeOpenedAt: new Date(DISPUTE_OPENED_AT * 1000) });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "CHARGE_DISPUTE_OPENED",
        chargeId: "ch_123",
        disputeId: "dp_123",
        transactionId: payment.id,
        userId: payment.userId
      });
    });

    it("records the opened dispute of a charge Stripe sent expanded", async () => {
      const { service, stripeTransactionRepository } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeOpened(
        createChargeDisputeCreatedEvent({ id: "dp_123", charge: mock<Stripe.Charge>({ id: "ch_123" }), status: "needs_response" })
      );

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: "ch_123" });
    });

    it("ignores an opened dispute on a charge with no recorded transaction", async () => {
      const { service, stripeTransactionRepository, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.recordDisputeOpened(createChargeDisputeCreatedEvent({ id: "dp_123", charge: "ch_unknown", status: "needs_response" }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({
        event: "CHARGE_DISPUTE_NO_TRANSACTION",
        chargeId: "ch_unknown",
        disputeId: "dp_123",
        status: "needs_response"
      });
    });

    it("leaves a prevented dispute unrecorded, as it never becomes a chargeback", async () => {
      const { service, stripeTransactionRepository, jobQueueService, logger } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeOpened(createChargeDisputeCreatedEvent({ id: "dp_123", charge: "ch_123", status: "prevented" }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledExactlyOnceWith({
        event: "CHARGE_DISPUTE_PREVENTED",
        chargeId: "ch_123",
        disputeId: "dp_123",
        transactionId: payment.id,
        userId: payment.userId
      });
    });

    it.each([
      ["the same dispute delivered again", DISPUTE_OPENED_AT],
      ["a dispute older than the recorded one", DISPUTE_OPENED_AT - 60]
    ])("records nothing for %s", async (_case, created) => {
      const { service, stripeTransactionRepository, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", disputeOpenedAt: new Date(DISPUTE_OPENED_AT * 1000) })
      );

      await service.recordDisputeOpened(createChargeDisputeCreatedEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }, created));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "CHARGE_DISPUTE_OPENED" }));
    });

    it("records a dispute opened after the one already recorded", async () => {
      const { service, stripeTransactionRepository } = setup();
      const payment = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "succeeded",
        disputeOpenedAt: new Date(DISPUTE_OPENED_AT * 1000)
      });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeOpened(createChargeDisputeCreatedEvent({ id: "dp_456", charge: "ch_123", status: "needs_response" }, DISPUTE_OPENED_AT + 60));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeOpenedAt: new Date((DISPUTE_OPENED_AT + 60) * 1000)
      });
    });
  });

  describe("recordDisputeFundsWithdrawn", () => {
    it("records the withdrawal on the card payment and queues its affiliate commission sync, leaving the payer's balance alone", async () => {
      const { service, stripeTransactionRepository, refillService, jobQueueService, logger } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeFundsWithdrawn(createChargeDisputeFundsWithdrawnEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }));

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: "ch_123" });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeFundsWithdrawnAt: new Date(DISPUTE_FUNDS_WITHDRAWN_AT * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "CHARGE_DISPUTE_FUNDS_WITHDRAWN",
        chargeId: "ch_123",
        disputeId: "dp_123",
        transactionId: payment.id,
        userId: payment.userId
      });
    });

    it("ignores a withdrawal on a charge with no recorded transaction", async () => {
      const { service, stripeTransactionRepository, jobQueueService, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.recordDisputeFundsWithdrawn(createChargeDisputeFundsWithdrawnEvent({ id: "dp_123", charge: "ch_unknown", status: "needs_response" }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({
        event: "CHARGE_DISPUTE_NO_TRANSACTION",
        chargeId: "ch_unknown",
        disputeId: "dp_123",
        status: "needs_response"
      });
    });

    it.each([
      ["the same withdrawal delivered again", DISPUTE_FUNDS_WITHDRAWN_AT],
      ["a withdrawal older than the recorded one", DISPUTE_FUNDS_WITHDRAWN_AT - 60]
    ])("neither records nor queues anything for %s", async (_case, created) => {
      const { service, stripeTransactionRepository, jobQueueService, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({
          type: "payment_intent",
          status: "succeeded",
          disputeFundsWithdrawnAt: new Date(DISPUTE_FUNDS_WITHDRAWN_AT * 1000)
        })
      );

      await service.recordDisputeFundsWithdrawn(createChargeDisputeFundsWithdrawnEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }, created));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "CHARGE_DISPUTE_FUNDS_WITHDRAWN" }));
    });

    it("records a withdrawal that follows the one already recorded", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const payment = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "succeeded",
        disputeFundsWithdrawnAt: new Date(DISPUTE_FUNDS_WITHDRAWN_AT * 1000)
      });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeFundsWithdrawn(
        createChargeDisputeFundsWithdrawnEvent({ id: "dp_456", charge: "ch_123", status: "needs_response" }, DISPUTE_FUNDS_WITHDRAWN_AT + 60)
      );

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeFundsWithdrawnAt: new Date((DISPUTE_FUNDS_WITHDRAWN_AT + 60) * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
    });

    it.each(["coupon_claim", "manual_credit"] as const)("records the withdrawal without queuing an affiliate commission sync for a %s charge", async type => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const transaction = generateDatabaseStripeTransaction({ type, status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.recordDisputeFundsWithdrawn(createChargeDisputeFundsWithdrawnEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, { disputeFundsWithdrawnAt: expect.any(Date) });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("fails the delivery when the affiliate commission sync cannot be queued, so Stripe retries it", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const error = new Error("Queue SyncAffiliateCommission does not exist");
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded" }));
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(
        service.recordDisputeFundsWithdrawn(createChargeDisputeFundsWithdrawnEvent({ id: "dp_123", charge: "ch_123", status: "needs_response" }))
      ).rejects.toBe(error);
    });
  });

  describe("recordDisputeClosed", () => {
    it("records the lost dispute on the card payment and queues its affiliate commission sync, leaving the payer's balance alone", async () => {
      const { service, stripeTransactionRepository, refillService, jobQueueService, logger } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123", disputeLostAt: null });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }, DISPUTE_CLOSED_AT));

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: "ch_123" });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000),
        disputeLostAt: new Date(DISPUTE_CLOSED_AT * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "CHARGE_DISPUTE_LOST",
        chargeId: "ch_123",
        disputeId: "dp_123",
        status: "lost",
        transactionId: payment.id,
        userId: payment.userId
      });
    });

    it("records the closed dispute of a charge Stripe sent expanded", async () => {
      const { service, stripeTransactionRepository } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: mock<Stripe.Charge>({ id: "ch_123" }), status: "lost" }));

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ stripeChargeId: "ch_123" });
    });

    it.each(["won", "warning_closed"] as const)(
      "records a dispute closed as %s without marking it lost and queues the affiliate commission sync",
      async status => {
        const { service, stripeTransactionRepository, refillService, jobQueueService, logger } = setup();
        const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
        stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

        await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status }));

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, { disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000) });
        expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith({
          event: "CHARGE_DISPUTE_CLOSED",
          chargeId: "ch_123",
          disputeId: "dp_123",
          status,
          transactionId: payment.id,
          userId: payment.userId
        });
      }
    );

    it("queues the reversal of the commission earned on a charge with no recorded transaction when its dispute is lost", async () => {
      const { service, stripeTransactionRepository, jobQueueService, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_unknown", status: "lost" }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(
        new ReverseDeletedPaymentCommission({ stripeChargeId: "ch_unknown", reversal: { reason: "dispute_lost" } })
      );
      expect(logger.warn).toHaveBeenCalledWith({ event: "CHARGE_DISPUTE_NO_TRANSACTION", chargeId: "ch_unknown", disputeId: "dp_123", status: "lost" });
    });

    it("queues the reversal under the id of a charge Stripe sent expanded", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: mock<Stripe.Charge>({ id: "ch_unknown" }), status: "lost" }));

      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(
        new ReverseDeletedPaymentCommission({ stripeChargeId: "ch_unknown", reversal: { reason: "dispute_lost" } })
      );
    });

    it.each(["won", "warning_closed"] as const)("queues nothing for a dispute closed as %s on a charge with no recorded transaction", async status => {
      const { service, stripeTransactionRepository, jobQueueService, logger } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_unknown", status }));

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "CHARGE_DISPUTE_NO_TRANSACTION", chargeId: "ch_unknown", disputeId: "dp_123", status });
    });

    it("neither records nor queues anything again when the lost dispute is already recorded", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123", disputeLostAt: new Date() })
      );

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("records a lost dispute on a payment whose earlier dispute closed in Console's favour", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const payment = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "succeeded",
        disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000),
        disputeLostAt: null
      });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000),
        disputeLostAt: new Date(DISPUTE_CLOSED_AT * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledOnce();
    });

    it.each([
      ["the same closed dispute delivered again", DISPUTE_CLOSED_AT],
      ["a dispute closed before the recorded one", DISPUTE_CLOSED_AT - 60]
    ])("neither records nor queues anything for %s", async (_case, created) => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000) })
      );

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "won" }, created));

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("records a dispute closed after the one already recorded", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const payment = generateDatabaseStripeTransaction({
        type: "payment_intent",
        status: "succeeded",
        disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000)
      });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_456", charge: "ch_123", status: "won" }, DISPUTE_CLOSED_AT + 60));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeClosedAt: new Date((DISPUTE_CLOSED_AT + 60) * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
    });

    it.each(["needs_response", "under_review", "warning_needs_response", "warning_under_review"] as const)(
      "neither records nor queues anything for a won dispute while another dispute on the charge is %s",
      async otherStatus => {
        const { service, stripe, stripeTransactionRepository, jobQueueService, logger } = setup();
        const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
        stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);
        const disputesList = vi.spyOn(stripe.disputes, "list").mockResolvedValue(
          disputeListOf([
            { id: "dp_123", status: "won" },
            { id: "dp_456", status: otherStatus }
          ])
        );

        await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "won" }));

        expect(disputesList).toHaveBeenCalledExactlyOnceWith({ charge: "ch_123", limit: 100 });
        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledExactlyOnceWith({
          event: "CHARGE_DISPUTE_CLOSED_WITH_ANOTHER_OPEN",
          chargeId: "ch_123",
          disputeId: "dp_123",
          status: "won",
          transactionId: payment.id,
          userId: payment.userId
        });
      }
    );

    it.each(["won", "lost", "warning_closed", "prevented"] as const)(
      "records a won dispute when the other dispute on the charge is already %s",
      async otherStatus => {
        const { service, stripe, stripeTransactionRepository, jobQueueService } = setup();
        const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
        stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);
        vi.spyOn(stripe.disputes, "list").mockResolvedValue(
          disputeListOf([
            { id: "dp_123", status: "won" },
            { id: "dp_456", status: otherStatus }
          ])
        );

        await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "won" }));

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, { disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000) });
        expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
      }
    );

    it("records a won dispute that Stripe still lists as under review", async () => {
      const { service, stripe, stripeTransactionRepository, jobQueueService } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);
      vi.spyOn(stripe.disputes, "list").mockResolvedValue(disputeListOf([{ id: "dp_123", status: "under_review" }]));

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "won" }));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, { disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000) });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
    });

    it("asks Stripe about the other disputes on the charge before locking the payment", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" })
      );
      const disputesList = vi.spyOn(stripe.disputes, "list").mockResolvedValue(disputeListOf([{ id: "dp_123", status: "won" }]));

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "won" }));

      expect(disputesList.mock.invocationCallOrder[0]).toBeLessThan(stripeTransactionRepository.findOneByAndLock.mock.invocationCallOrder[0]);
    });

    it("looks up the other disputes under the id of a charge Stripe sent expanded", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" })
      );
      const disputesList = vi.spyOn(stripe.disputes, "list");

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: mock<Stripe.Charge>({ id: "ch_123" }), status: "won" }));

      expect(disputesList).toHaveBeenCalledExactlyOnceWith({ charge: "ch_123", limit: 100 });
    });

    it("records a lost dispute without waiting for another dispute on the charge", async () => {
      const { service, stripe, stripeTransactionRepository, jobQueueService } = setup();
      const payment = generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);
      const disputesList = vi.spyOn(stripe.disputes, "list").mockResolvedValue(disputeListOf([{ id: "dp_456", status: "needs_response" }]));

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }));

      expect(disputesList).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(payment.id, {
        disputeClosedAt: new Date(DISPUTE_CLOSED_AT * 1000),
        disputeLostAt: new Date(DISPUTE_CLOSED_AT * 1000)
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "dispute" }));
    });

    it.each(["coupon_claim", "manual_credit"] as const)("records the lost dispute without queuing an affiliate commission sync for a %s charge", async type => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const transaction = generateDatabaseStripeTransaction({ type, status: "succeeded", stripeChargeId: "ch_123" });
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(transaction);

      await service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }));

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, {
        disputeClosedAt: expect.any(Date),
        disputeLostAt: expect.any(Date)
      });
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("fails the delivery when the affiliate commission sync cannot be queued, so Stripe retries it", async () => {
      const { service, stripeTransactionRepository, jobQueueService } = setup();
      const error = new Error("Queue SyncAffiliateCommission does not exist");
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(generateDatabaseStripeTransaction({ type: "payment_intent", status: "succeeded" }));
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(service.recordDisputeClosed(createChargeDisputeClosedEvent({ id: "dp_123", charge: "ch_123", status: "lost" }))).rejects.toBe(error);
    });
  });

  function setup(input: { persistTransactions?: boolean } = {}) {
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    const persistedTransactions = container.resolve(StripeTransactionRepository);
    const refillService = mock<RefillService>();
    const firstPurchaseBonusService = mock<FirstPurchaseBonusService>();
    firstPurchaseBonusService.getEligibleBonusAmount.mockResolvedValue({ bonusCents: 0, window: null });
    firstPurchaseBonusService.recordGrant.mockImplementation(async (_transaction, bonusCents) => bonusCents);
    const userRepository = mock<UserRepository>();
    const organizationRepository = mock<OrganizationRepository>();
    const personalOrganizationService = mock<PersonalOrganizationService>();
    personalOrganizationService.ensureForUser.mockImplementation(async user => createOrganization({ type: "personal", createdByUserId: user.id }));
    const payerService = new PayerService(
      mock<AuthService>(),
      mock<ExecutionContextService>(),
      organizationRepository,
      userRepository,
      personalOrganizationService
    );
    const domainEventsService = mock<DomainEventsService>();
    const jobQueueService = mock<JobQueueService>();
    const analyticsService = mock<AnalyticsService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(false);
    const logger = mock<LoggerService>();
    const paymentCreditService = mock<PaymentCreditService>();
    const persistedBonusService = new FirstPurchaseBonusService(
      persistedTransactions,
      container.resolve(FirstPurchaseBonusWinBackRepository),
      analyticsService,
      container.resolve(UserRepository),
      container.resolve(OrganizationRepository),
      () => logger
    );

    const toppedUpWallet = { walletId: 42, address: "akash1toppedupwallet" };
    refillService.topUpWallet.mockResolvedValue(toppedUpWallet);

    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });
    vi.spyOn(stripe.disputes, "list").mockResolvedValue(disputeListOf([]));

    const service = new StripeTransactionService(
      stripe,
      input.persistTransactions ? persistedTransactions : stripeTransactionRepository,
      refillService,
      input.persistTransactions ? persistedBonusService : firstPurchaseBonusService,
      mock<TimerService>(),
      payerService,
      domainEventsService,
      jobQueueService,
      analyticsService,
      organizationRepository,
      featureFlagsService,
      paymentCreditService,
      container.resolve(TxService),
      () => logger
    );

    async function settleDeletedTeamPayment(input: { paymentIntentId: string; lockedStatus?: StripeTransactionOutput["status"] | null }) {
      const team = createOrganization({ type: "team", stripeCustomerId: "cus_team", deletedAt: new Date() });
      const transaction = generateDatabaseStripeTransaction({ type: "payment_intent", status: "created", amount: 5000, organizationId: team.id });
      organizationRepository.findOneBy.mockResolvedValue(team);
      organizationRepository.findById.mockResolvedValue(team);
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(
        input.lockedStatus === null ? undefined : { ...transaction, status: input.lockedStatus ?? transaction.status }
      );

      const outcome = await service.settlePaymentIntent(
        createPaymentIntentSucceededEvent({
          id: input.paymentIntentId,
          customer: "cus_team",
          amount: 5000,
          amount_received: 5000,
          metadata: { internal_transaction_id: transaction.id }
        })
      );

      return { outcome, transaction, team };
    }

    async function settlePersisted(purchase: StripeTransactionOutput, ids: { stripePaymentIntentId?: string; chargeId?: string } = {}) {
      return await service.settleSucceededTransaction({
        transactionId: purchase.id,
        chargeId: ids.chargeId ?? `ch_${faker.string.alphanumeric(24)}`,
        paymentMethodType: "card",
        cardBrand: "visa",
        cardLast4: "4242",
        receiptUrl: undefined,
        stripePaymentIntentId: ids.stripePaymentIntentId ?? `pi_${faker.string.alphanumeric(24)}`,
        paymentAmount: purchase.amount,
        customerUserId: undefined,
        eventDescription: `payment_intent for ${purchase.id}`,
        isAutoRecharge: false
      });
    }

    return {
      service,
      settlePersisted,
      settleDeletedTeamPayment,
      paymentCreditService,
      stripe,
      stripeTransactionRepository,
      persistedTransactions,
      persistedBonusService,
      refillService,
      firstPurchaseBonusService,
      userRepository,
      organizationRepository,
      personalOrganizationService,
      domainEventsService,
      jobQueueService,
      analyticsService,
      featureFlagsService,
      logger,
      toppedUpWallet
    };
  }

  function chargeAlreadyRefundedError() {
    return new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      code: "charge_already_refunded",
      message: "Charge ch_team has already been refunded."
    });
  }

  function refundListOf(refunds: Pick<Stripe.Refund, "amount" | "status">[]) {
    return mock<Stripe.Response<Stripe.ApiList<Stripe.Refund>>>({
      data: refunds.map(refund => mock<Stripe.Refund>({ id: `re_${faker.string.alphanumeric(14)}`, ...refund })),
      has_more: false
    });
  }

  function disputeListOf(disputes: Pick<Stripe.Dispute, "id" | "status">[]) {
    return mock<Stripe.Response<Stripe.ApiList<Stripe.Dispute>>>({
      data: disputes.map(dispute => mock<Stripe.Dispute>(dispute)),
      has_more: false
    });
  }

  function createPaymentIntentSucceededEvent(paymentIntent: Partial<Stripe.PaymentIntent>): Stripe.PaymentIntentSucceededEvent {
    return {
      id: "evt_123",
      type: "payment_intent.succeeded",
      data: { object: paymentIntent as Stripe.PaymentIntent }
    } as Stripe.PaymentIntentSucceededEvent;
  }

  function createPaymentIntentFailedEvent(paymentIntent: Partial<Stripe.PaymentIntent>): Stripe.PaymentIntentPaymentFailedEvent {
    return {
      id: `evt_${faker.string.alphanumeric(24)}`,
      type: "payment_intent.payment_failed",
      data: { object: { metadata: {}, ...paymentIntent } as Stripe.PaymentIntent }
    } as Stripe.PaymentIntentPaymentFailedEvent;
  }

  function createCardDecline() {
    return mock<Stripe.PaymentIntent.LastPaymentError>({
      type: "card_error",
      code: "card_declined",
      decline_code: "insufficient_funds",
      message: "Your card has insufficient funds.",
      payment_method: mock<Stripe.PaymentMethod>({ type: "card", card: mock<Stripe.PaymentMethod.Card>({ brand: "visa" }) })
    });
  }

  function createPaymentIntentCanceledEvent(paymentIntent: Partial<Stripe.PaymentIntent>): Stripe.PaymentIntentCanceledEvent {
    return {
      id: "evt_123",
      type: "payment_intent.canceled",
      data: { object: paymentIntent as Stripe.PaymentIntent }
    } as Stripe.PaymentIntentCanceledEvent;
  }

  function createChargeRefundedEvent(params: {
    id: string;
    customer: string | null;
    amount?: number;
    amount_refunded: number;
    refunded: boolean;
    payment_intent?: string | null;
  }): Stripe.ChargeRefundedEvent {
    return {
      id: "evt_123",
      type: "charge.refunded",
      data: {
        object: {
          id: params.id,
          customer: params.customer,
          amount: params.amount,
          amount_refunded: params.amount_refunded,
          refunded: params.refunded,
          payment_intent: params.payment_intent ?? null
        } as Stripe.Charge
      }
    } as Stripe.ChargeRefundedEvent;
  }

  function createChargeDisputeCreatedEvent(
    dispute: Pick<Stripe.Dispute, "id" | "charge" | "status">,
    created = DISPUTE_OPENED_AT
  ): Stripe.ChargeDisputeCreatedEvent {
    return {
      id: "evt_123",
      type: "charge.dispute.created",
      created,
      data: { object: dispute as Stripe.Dispute }
    } as Stripe.ChargeDisputeCreatedEvent;
  }

  function createChargeDisputeFundsWithdrawnEvent(
    dispute: Pick<Stripe.Dispute, "id" | "charge" | "status">,
    created = DISPUTE_FUNDS_WITHDRAWN_AT
  ): Stripe.ChargeDisputeFundsWithdrawnEvent {
    return {
      id: "evt_123",
      type: "charge.dispute.funds_withdrawn",
      created,
      data: { object: dispute as Stripe.Dispute }
    } as Stripe.ChargeDisputeFundsWithdrawnEvent;
  }

  function createChargeDisputeClosedEvent(
    dispute: Pick<Stripe.Dispute, "id" | "charge" | "status">,
    created = DISPUTE_CLOSED_AT
  ): Stripe.ChargeDisputeClosedEvent {
    return {
      id: "evt_123",
      type: "charge.dispute.closed",
      created,
      data: { object: dispute as Stripe.Dispute }
    } as Stripe.ChargeDisputeClosedEvent;
  }

  function createInvoicePaymentSucceededEvent(invoice: Partial<Stripe.Invoice>): Stripe.InvoicePaymentSucceededEvent {
    return {
      id: "evt_123",
      type: "invoice.payment_succeeded",
      data: { object: invoice as Stripe.Invoice }
    } as Stripe.InvoicePaymentSucceededEvent;
  }

  function createInvoicePaidEvent(invoice: Partial<Stripe.Invoice>): Stripe.InvoicePaidEvent {
    return {
      id: "evt_123",
      type: "invoice.paid",
      data: { object: invoice as Stripe.Invoice }
    } as Stripe.InvoicePaidEvent;
  }
});
