import { mock } from "@akashnetwork/dev-config/test/mock";
import type { CreateLogger } from "@akashnetwork/logging";
import { faker } from "@faker-js/faker";
import { describe, expect, it, onTestFinished, vi } from "bun:test";
import { addDays, addSeconds, subSeconds } from "date-fns";
import createHttpError from "http-errors";
import { PostgresError } from "postgres";

import type { AffiliateOutput, AffiliateRepository } from "@src/affiliate/repositories/affiliate/affiliate.repository";
import type { ReferralOutput, ReferralRepository } from "@src/affiliate/repositories/referral/referral.repository";
import type { BillingConfig } from "@src/billing/providers";
import type {
  AffiliateCommissionLane,
  PaymentMethodRepository,
  StripeTransactionOutput,
  StripeTransactionRepository,
  UserWalletRepository
} from "@src/billing/repositories";
import type { PaymentCreditOutput, PaymentCreditRepository } from "@src/billing/repositories/payment-credit/payment-credit.repository";
import type { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import type { RefillService } from "@src/billing/services/refill/refill.service";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import type { UserRepository } from "@src/user/repositories/user/user.repository";
import type { ReferredUsageService } from "../referred-usage/referred-usage.service";
import { AffiliateCommissionService } from "./affiliate-commission.service";
import { SyncAffiliateCommission } from "./sync-affiliate-commission.job";

import { createAffiliate } from "@test/seeders/affiliate.seeder";
import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { createOrganization } from "@test/seeders/organization.seeder";
import { createPaymentCredit } from "@test/seeders/payment-credit.seeder";
import { createReferral } from "@test/seeders/referral.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const HOLD_SECONDS = 30 * 24 * 60 * 60;

describe(AffiliateCommissionService.name, () => {
  describe("syncCommission", () => {
    it("holds 5% of a referred user's card payment for the affiliate's personal organization and schedules its release", async () => {
      const {
        service,
        payment,
        affiliate,
        affiliatePersonalOrganization,
        commission,
        stripeTransactionRepository,
        jobQueueService,
        refillService,
        analyticsService,
        logger
      } = setup({ paymentAmount: 10000 });
      const releasesAt = addSeconds(commission.createdAt, HOLD_SECONDS);

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith({
        userId: affiliate.userId,
        organizationId: affiliatePersonalOrganization.id,
        amount: 500,
        amountRefunded: 0,
        sourceTransactionId: payment.id,
        sourceStripeChargeId: payment.stripeChargeId
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "release" }), {
        startAfter: releasesAt
      });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_held", {
        amount_cents: 500,
        source_transaction_id: payment.id,
        referred_user_id: payment.userId,
        releases_at: releasesAt.toISOString()
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_HELD",
        commissionId: commission.id,
        affiliateUserId: affiliate.userId,
        sourceTransactionId: payment.id,
        amountCents: 500,
        grossAmountCents: 500,
        releasesAt
      });
    });

    it("schedules the release as long after the commission as the configured hold", async () => {
      const { service, payment, commission, jobQueueService } = setup({ holdSeconds: 120 });

      await service.syncCommission(payment.id, "settlement");

      expect(jobQueueService.enqueue).toHaveBeenCalledWith(expect.anything(), { startAfter: addSeconds(commission.createdAt, 120) });
    });

    it("records the commission before scheduling its release", async () => {
      const { service, payment, stripeTransactionRepository, jobQueueService } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission.mock.invocationCallOrder[0]).toBeLessThan(
        jobQueueService.enqueue.mock.invocationCallOrder[0]
      );
    });

    it("holds the payment row lock for the whole sync so concurrent syncs of the same payment serialize", async () => {
      const { service, payment, txService, stripeTransactionRepository, jobQueueService } = setup();
      const ranInsideTransaction: Record<string, boolean> = {};
      let insideTransaction = false;
      txService.transaction.mockImplementation(async cb => {
        insideTransaction = true;
        try {
          return await cb();
        } finally {
          insideTransaction = false;
        }
      });
      stripeTransactionRepository.findOneByAndLock.mockImplementation(async () => {
        ranInsideTransaction.lockPayment = insideTransaction;
        return payment;
      });
      jobQueueService.enqueue.mockImplementation(async () => {
        ranInsideTransaction.scheduleRelease = insideTransaction;
        return "job-id";
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ id: payment.id });
      expect(ranInsideTransaction).toEqual({ lockPayment: true, scheduleRelease: true });
    });

    it.each([
      { paymentAmount: 1234, commissionAmount: 61 },
      { paymentAmount: 10000, commissionAmount: 500 },
      { paymentAmount: 39, commissionAmount: 1 },
      { paymentAmount: 20, commissionAmount: 1 }
    ])("rounds a $paymentAmount cent payment down to a $commissionAmount cent commission", async ({ paymentAmount, commissionAmount }) => {
      const { service, payment, stripeTransactionRepository } = setup({ paymentAmount });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(
        expect.objectContaining({ amount: commissionAmount, amountRefunded: 0 })
      );
    });

    it("holds nothing when 5% of the payment rounds down to zero cents", async () => {
      const { service, payment, stripeTransactionRepository, jobQueueService, logger } = setup({ paymentAmount: 19 });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason: "below_one_cent" });
    });

    it("checks the affiliate program flag for the affiliate who would be credited", async () => {
      const { service, payment, affiliate, featureFlagsService } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.AFFILIATE_PROGRAM, { userId: affiliate.userId });
    });

    it.each([
      { reason: "program_disabled", input: { isProgramEnabled: false } },
      { reason: "affiliate_revoked", input: { affiliateRevokedAt: new Date().toISOString() } },
      { reason: "affiliate_abuse_locked", input: { affiliateAbuseLockedAt: new Date() } },
      { reason: "shared_payment_method", input: { sharesPaymentMethod: true } },
      { reason: "credit_not_landed", input: { paymentCreditStatus: "pending" as const } },
      { reason: "credit_not_landed", input: { hasPaymentCredit: false } }
    ])("holds nothing when the payment is skipped as $reason", async ({ reason, input }) => {
      const { service, payment, stripeTransactionRepository, jobQueueService, logger } = setup(input);

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason });
    });

    it("looks up the credit of the payment it holds commission for", async () => {
      const { service, payment, paymentCreditRepository } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(paymentCreditRepository.findByTransactionId).toHaveBeenCalledWith(payment.id);
    });

    it("skips a payment whose credit has not landed without locking it", async () => {
      const { service, payment, stripeTransactionRepository } = setup({ paymentCreditStatus: "pending" });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findOneByAndLock).not.toHaveBeenCalled();
    });

    it.each(["release", "refund", "dispute"] as const)("does not look up the payment's credit on a %s sync", async trigger => {
      const { service, payment, paymentCreditRepository, stripeTransactionRepository } = setup({ paymentCreditStatus: "pending" });

      await service.syncCommission(payment.id, trigger);

      expect(paymentCreditRepository.findByTransactionId).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.findOneByAndLock).toHaveBeenCalledWith({ id: payment.id });
    });

    it("holds nothing for a payer who was not referred", async () => {
      const { service, payment, referralRepository, stripeTransactionRepository, jobQueueService, analyticsService, logger } = setup({ isReferred: false });

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.findWithAffiliateByReferredUserId).toHaveBeenCalledWith(payment.userId);
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason: "not_referred" });
    });

    it("holds a payment made exactly 3 months after the referral", async () => {
      const { service, payment, stripeTransactionRepository } = setup({
        referredAt: "2025-04-15T10:00:00.000Z",
        paymentCreatedAt: new Date("2025-07-15T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalled();
    });

    it("holds nothing for a payment made more than 3 months after the referral", async () => {
      const { service, payment, stripeTransactionRepository, logger } = setup({
        referredAt: "2025-04-15T10:00:00.000Z",
        paymentCreatedAt: new Date("2025-07-16T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_SKIPPED",
        transactionId: payment.id,
        reason: "commission_window_ended"
      });
    });

    it("compares the payer's cards with the affiliate's", async () => {
      const { service, payment, affiliate, paymentMethodRepository } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(paymentMethodRepository.hasSharedFingerprint).toHaveBeenCalledWith(
        { userId: payment.userId, organizationId: payment.organizationId },
        affiliate.userId
      );
    });

    it("checks the abuse lock of the affiliate's own wallet", async () => {
      const { service, payment, affiliate, userWalletRepository } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(affiliate.userId);
    });

    it("holds the commission of a payment by a team the referred user created, whichever member paid", async () => {
      const referredUserId = faker.string.uuid();
      const team = createOrganization({ type: "team", createdByUserId: referredUserId });
      const { service, payment, affiliate, referralRepository, paymentMethodRepository, stripeTransactionRepository, analyticsService } = setup({
        paymentOrganization: team
      });

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.findWithAffiliateByReferredUserId).toHaveBeenCalledWith(referredUserId);
      expect(paymentMethodRepository.hasSharedFingerprint).toHaveBeenCalledWith({ userId: referredUserId, organizationId: team.id }, affiliate.userId);
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(expect.objectContaining({ userId: affiliate.userId, amount: 500 }));
      expect(analyticsService.track).toHaveBeenCalledWith(
        affiliate.userId,
        "affiliate_commission_held",
        expect.objectContaining({ referred_user_id: referredUserId })
      );
    });

    it("counts a personal organization's payment for the user it belongs to", async () => {
      const owner = faker.string.uuid();
      const personal = createOrganization({ type: "personal", createdByUserId: owner });
      const { service, payment, referralRepository, organizationRepository } = setup({ paymentOrganization: personal });

      await service.syncCommission(payment.id, "settlement");

      expect(organizationRepository.findById).toHaveBeenCalledWith(personal.id);
      expect(referralRepository.findWithAffiliateByReferredUserId).toHaveBeenCalledWith(owner);
    });

    it.each([
      { case: "whose creator deleted their account", paymentOrganization: createOrganization({ type: "team", createdByUserId: null }) },
      { case: "that no longer exists", paymentOrganization: createOrganization({ type: "team" }), isOrganizationGone: true }
    ])("holds nothing for a payment by an organization $case", async ({ paymentOrganization, isOrganizationGone }) => {
      const { service, payment, referralRepository, stripeTransactionRepository, logger } = setup({ paymentOrganization, isOrganizationGone });

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.findWithAffiliateByReferredUserId).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason: "not_referred" });
    });

    it("files the commission into the personal organization it provisions for the affiliate", async () => {
      const { service, payment, affiliateUser, affiliatePersonalOrganization, personalOrganizationService, stripeTransactionRepository } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(personalOrganizationService.ensureForUser).toHaveBeenCalledWith(affiliateUser);
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(
        expect.objectContaining({ userId: affiliateUser.id, organizationId: affiliatePersonalOrganization.id })
      );
    });

    it("records no commission for an affiliate whose user account is gone", async () => {
      const { service, payment, stripeTransactionRepository } = setup({ isAffiliateUserGone: true });

      await expect(service.syncCommission(payment.id, "settlement")).rejects.toThrow(/has no user account/);
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
    });

    it("holds the commission of an affiliate who has no wallet yet", async () => {
      const { service, payment, stripeTransactionRepository } = setup({ affiliateHasWallet: false });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalled();
    });

    it("does nothing when the payment already has its commission", async () => {
      const { service, payment, stripeTransactionRepository, referralRepository, jobQueueService, refillService } = setup({ hasCommission: true });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findAffiliateCommissionBySourceAndLock).toHaveBeenCalledWith(payment.id, { bonus: false });
      expect(referralRepository.findWithAffiliateByReferredUserId).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("holds only what is left of the commission of a payment partly refunded before its first sync", async () => {
      const { service, payment, affiliate, affiliatePersonalOrganization, stripeTransactionRepository, analyticsService } = setup({
        paymentAmount: 10000,
        paymentAmountRefunded: 4000
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith({
        userId: affiliate.userId,
        organizationId: affiliatePersonalOrganization.id,
        amount: 500,
        amountRefunded: 200,
        sourceTransactionId: payment.id,
        sourceStripeChargeId: payment.stripeChargeId
      });
      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_held", expect.objectContaining({ amount_cents: 300 }));
    });

    it("holds nothing for a payment fully refunded before its first sync", async () => {
      const { service, payment, stripeTransactionRepository, logger } = setup({
        paymentStatus: "refunded",
        paymentAmount: 10000,
        paymentAmountRefunded: 10000
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason: "nothing_left_to_grant" });
    });

    it("holds nothing for a payment lost to a dispute before its first sync", async () => {
      const { service, payment, stripeTransactionRepository, logger } = setup({ paymentDisputeLostAt: new Date() });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_SKIPPED", transactionId: payment.id, reason: "nothing_left_to_grant" });
    });

    it.each(["release", "refund", "dispute"] as const)("records nothing when a %s sync finds no commission", async trigger => {
      const { service, payment, referralRepository, stripeTransactionRepository, refillService } = setup({ paymentAmountRefunded: 4000 });

      await service.syncCommission(payment.id, trigger);

      expect(referralRepository.findWithAffiliateByReferredUserId).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it.each(["created", "pending", "requires_action", "failed", "canceled"] as const)("does nothing for a %s payment", async paymentStatus => {
      const { service, payment, stripeTransactionRepository } = setup({ paymentStatus });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findAffiliateCommissionBySourceAndLock).not.toHaveBeenCalled();
    });

    it.each(["coupon_claim", "manual_credit", "affiliate_commission"] as const)("does nothing for a %s transaction", async paymentType => {
      const { service, payment, stripeTransactionRepository } = setup({ paymentType });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findAffiliateCommissionBySourceAndLock).not.toHaveBeenCalled();
    });

    it("does nothing when the payment no longer exists", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneByAndLock.mockResolvedValue(undefined);

      await service.syncCommission("missing-transaction-id", "release");

      expect(stripeTransactionRepository.findAffiliateCommissionBySourceAndLock).not.toHaveBeenCalled();
    });

    it("treats a commission that another sync recorded first as already held", async () => {
      const { service, payment, stripeTransactionRepository, jobQueueService, analyticsService, logger } = setup();
      stripeTransactionRepository.createAffiliateCommission.mockRejectedValue(createUniqueViolation("stripe_transactions_source_transaction_id_unique"));

      await expect(service.syncCommission(payment.id, "settlement")).resolves.toBeUndefined();

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_ALREADY_GRANTED", transactionId: payment.id });
    });

    it("rethrows any other failure to record the commission so the job retries", async () => {
      const { service, payment, stripeTransactionRepository, jobQueueService } = setup();
      const error = new Error("connection terminated");
      stripeTransactionRepository.createAffiliateCommission.mockRejectedValue(error);

      await expect(service.syncCommission(payment.id, "settlement")).rejects.toBe(error);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("rethrows a failure to schedule the release so the job retries without reporting a hold", async () => {
      const { service, payment, jobQueueService, analyticsService } = setup();
      const error = new Error("queue unavailable");
      jobQueueService.enqueue.mockRejectedValue(error);

      await expect(service.syncCommission(payment.id, "settlement")).rejects.toBe(error);

      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    describe("when the hold ends", () => {
      it("credits the held commission to the affiliate and marks it succeeded", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending"
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 0 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(
          500,
          { userId: affiliate.userId, organizationId: commission.organizationId },
          {
            endTrial: false,
            liftAbuseLock: false,
            payment: { source: "affiliate_commission", transactionId: commission.id, currency: "usd" }
          }
        );
        expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_released", {
          amount_cents: 500,
          source_transaction_id: payment.id,
          referred_user_id: payment.userId,
          affiliate_bonus: false
        });
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_RELEASED",
          commissionId: commission.id,
          affiliateUserId: affiliate.userId,
          sourceTransactionId: payment.id,
          amountCents: 500,
          affiliateBonus: false
        });
      });

      it("marks the commission succeeded before crediting it", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({ hasCommission: true, commissionStatus: "pending" });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById.mock.invocationCallOrder[0]).toBeLessThan(refillService.topUpWallet.mock.invocationCallOrder[0]);
      });

      it("credits only what the hold kept after a partial refund", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 200 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(300, expect.anything(), expect.anything());
      });

      it("credits no more than the payer's share still paid when a refund landed after the hold last saw the payment", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          paymentAmountRefunded: 6000
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 300 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(200, expect.anything(), expect.anything());
      });

      it("never credits more than the hold was already trimmed to", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 200 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(300, expect.anything(), expect.anything());
      });

      it("checks the affiliate program flag for the affiliate who holds the commission", async () => {
        const { service, payment, affiliate, featureFlagsService } = setup({ hasCommission: true, commissionStatus: "pending" });

        await service.syncCommission(payment.id, "release");

        expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.AFFILIATE_PROGRAM, { userId: affiliate.userId });
      });

      it("reports only what the hold still kept when it cancels a trimmed commission", async () => {
        const { service, payment, affiliate, analyticsService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionAmountRefunded: 200,
          isProgramEnabled: false
        });

        await service.syncCommission(payment.id, "release");

        expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_canceled", expect.objectContaining({ amount_cents: 300 }));
      });

      it("looks up the affiliate who holds the commission", async () => {
        const { service, payment, affiliate, affiliateRepository } = setup({ hasCommission: true, commissionStatus: "pending" });

        await service.syncCommission(payment.id, "release");

        expect(affiliateRepository.findOneBy).toHaveBeenCalledWith({ userId: affiliate.userId });
      });

      it.each([
        { reason: "program_disabled", input: { isProgramEnabled: false } },
        { reason: "affiliate_revoked", input: { affiliateRevokedAt: new Date().toISOString() } },
        { reason: "affiliate_revoked", input: { isAffiliateGone: true } },
        { reason: "affiliate_abuse_locked", input: { affiliateAbuseLockedAt: new Date() } },
        { reason: "nothing_left_to_grant", input: { paymentAmountRefunded: 10000 } }
      ])("cancels the held commission instead of crediting it as $reason", async ({ reason, input }) => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          ...input
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_canceled", {
          amount_cents: 500,
          source_transaction_id: payment.id,
          reason,
          affiliate_bonus: false
        });
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_CANCELED",
          commissionId: commission.id,
          sourceTransactionId: payment.id,
          reason,
          affiliateBonus: false
        });
      });

      it("cancels the held commission on the abuse lock of the wallet row it holds for the credit", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, userWalletRepository, refillService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          affiliateAbuseLockedAtCredit: new Date()
        });

        await service.syncCommission(payment.id, "release");

        expect(userWalletRepository.findOneByAndLock).toHaveBeenCalledWith({ userId: affiliate.userId });
        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_CANCELED",
          commissionId: commission.id,
          sourceTransactionId: payment.id,
          reason: "affiliate_abuse_locked",
          affiliateBonus: false
        });
      });

      it("credits the held commission of an affiliate who has no wallet yet", async () => {
        const { service, payment, affiliate, refillService } = setup({ hasCommission: true, commissionStatus: "pending", affiliateHasWallet: false });

        await service.syncCommission(payment.id, "release");

        expect(refillService.topUpWallet).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), expect.anything());
      });

      it("leaves a held commission whose affiliate account is gone untouched", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          isAffiliateAccountGone: true
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
      });

      it.each(["succeeded", "canceled"] as const)("credits nothing again for a commission already %s", async commissionStatus => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({ hasCommission: true, commissionStatus });

        await service.syncCommission(payment.id, "release");

        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      });

      it("rethrows a failed top-up so the job retries without reporting a release", async () => {
        const { service, payment, refillService, analyticsService } = setup({ hasCommission: true, commissionStatus: "pending" });
        const error = new Error("signer unavailable");
        refillService.topUpWallet.mockRejectedValue(error);

        await expect(service.syncCommission(payment.id, "release")).rejects.toBe(error);

        expect(analyticsService.track).not.toHaveBeenCalled();
      });
    });

    describe("when the referred payment is refunded or lost to a dispute during the hold", () => {
      it("shrinks the held commission to the payer's share still paid without touching any wallet", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          paymentAmountRefunded: 4000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 200 });
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(analyticsService.track).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_HOLD_REDUCED",
          commissionId: commission.id,
          sourceTransactionId: payment.id,
          amountCents: 300,
          reason: "refund"
        });
      });

      it("keeps a held commission trimmed below the payer's share still paid as it is", async () => {
        const { service, payment, stripeTransactionRepository } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          paymentAmountRefunded: 1000,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      });

      it("leaves the held commission as it is when a later sync finds the refund already applied", async () => {
        const { service, payment, stripeTransactionRepository } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      });

      it.each([
        { reason: "refund", trigger: "refund" as const, input: { paymentAmountRefunded: 10000 } },
        { reason: "dispute_lost", trigger: "dispute" as const, input: { paymentDisputeLostAt: new Date() } }
      ])("cancels the held commission on a full $reason without touching any wallet", async ({ reason, trigger, input }) => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentAmount: 10000,
          ...input
        });

        await service.syncCommission(payment.id, trigger);

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_canceled", expect.objectContaining({ reason }));
      });

      it("cancels the held commission of an affiliate account that is gone without reporting it", async () => {
        const { service, payment, commission, stripeTransactionRepository, analyticsService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          isAffiliateAccountGone: true,
          paymentAmountRefunded: 10000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "canceled", amountRefunded: 500 });
        expect(analyticsService.track).not.toHaveBeenCalled();
      });
    });

    describe("when the referred payment is disputed during the hold", () => {
      it.each([
        { state: "is still open", input: { paymentDisputeOpenedAt: new Date("2026-03-01T00:00:00Z") } },
        {
          state: "was opened after an earlier one closed",
          input: { paymentDisputeOpenedAt: new Date("2026-03-01T00:00:00Z"), paymentDisputeClosedAt: new Date("2026-02-01T00:00:00Z") }
        }
      ])("leaves the commission held when the hold ends while a dispute $state", async ({ input }) => {
        const { service, payment, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          ...input
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(analyticsService.track).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_RELEASE_DEFERRED",
          commissionId: commission.id,
          sourceTransactionId: payment.id,
          reason: "dispute_open"
        });
      });

      it("credits the held commission when the hold ends after the dispute closed in Console's favour", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          paymentDisputeOpenedAt: new Date("2026-02-01T00:00:00Z"),
          paymentDisputeClosedAt: new Date("2026-03-01T00:00:00Z")
        });

        await service.syncCommission(payment.id, "release");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "succeeded", amountRefunded: 0 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(500, expect.anything(), expect.anything());
        expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_RELEASE_DEFERRED" }));
      });

      it("credits the held commission as soon as a dispute closes in Console's favour once the hold is over", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeOpenedAt: new Date("2026-02-01T00:00:00Z"),
          paymentDisputeClosedAt: new Date("2026-03-01T00:00:00Z")
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "succeeded", amountRefunded: 0 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(500, expect.anything(), expect.anything());
      });

      it("keeps the commission held when a dispute closes in Console's favour before the hold is over", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS - 60),
          paymentDisputeOpenedAt: new Date("2026-02-01T00:00:00Z"),
          paymentDisputeClosedAt: new Date("2026-03-01T00:00:00Z")
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
      });

      it("keeps the commission held when a dispute closes while a later one is open, even once the hold is over", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeOpenedAt: new Date("2026-03-01T00:00:00Z"),
          paymentDisputeClosedAt: new Date("2026-02-01T00:00:00Z")
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
      });

      it("cancels a commission still held past its hold when the dispute is lost", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeOpenedAt: new Date("2026-02-01T00:00:00Z"),
          paymentDisputeClosedAt: new Date("2026-03-01T00:00:00Z"),
          paymentDisputeLostAt: new Date("2026-03-01T00:00:00Z")
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(analyticsService.track).toHaveBeenCalledWith(
          affiliate.userId,
          "affiliate_commission_canceled",
          expect.objectContaining({ reason: "dispute_lost" })
        );
      });

      it("credits nothing on a refund of a commission still held past its hold", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentAmount: 10000,
          paymentAmountRefunded: 4000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 200 });
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
      });
    });

    describe("when the referred payment is refunded or lost to a dispute after the release", () => {
      it("takes back 200 of a 500 cent commission when 40% of a $100 payment is refunded", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          commissionAmount: 500
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 200 });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
          200,
          { userId: affiliate.userId, organizationId: commission.organizationId },
          {
            currency: "usd",
            transactionId: commission.id,
            refundedBefore: 0,
            refundedAfter: 200
          }
        );
        expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_reversed", {
          amount_cents: 200,
          source_transaction_id: payment.id,
          referred_user_id: payment.userId,
          reason: "refund",
          affiliate_bonus: false
        });
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_REVERSED",
          commissionId: commission.id,
          affiliateUserId: affiliate.userId,
          sourceTransactionId: payment.id,
          amountCents: 200,
          totalReversedCents: 200,
          shortfallCents: 0,
          reason: "refund",
          affiliateBonus: false
        });
      });

      it("takes back the rest of the commission and marks it refunded once the payment is fully refunded", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentStatus: "refunded",
          paymentAmount: 10000,
          paymentAmountRefunded: 10000,
          commissionAmount: 500,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500, status: "refunded" });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(300, expect.objectContaining({ userId: affiliate.userId }), {
          currency: "usd",
          transactionId: commission.id,
          refundedBefore: 200,
          refundedAfter: 500
        });
      });

      it("takes back nothing more when a later sync finds the refund already reversed", async () => {
        const { service, payment, stripeTransactionRepository, refillService, analyticsService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          commissionAmount: 500,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(analyticsService.track).not.toHaveBeenCalled();
      });

      it("takes nothing back from a commission whose affiliate account is gone", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          isAffiliateAccountGone: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 4000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      });

      it("names the team's creator as the referred user when a team payment's commission is taken back", async () => {
        const referredUserId = faker.string.uuid();
        const { service, payment, affiliate, analyticsService } = setup({
          hasCommission: true,
          paymentOrganization: createOrganization({ type: "team", createdByUserId: referredUserId }),
          paymentAmount: 10000,
          paymentAmountRefunded: 4000
        });

        await service.syncCommission(payment.id, "refund");

        expect(analyticsService.track).toHaveBeenCalledWith(
          affiliate.userId,
          "affiliate_commission_reversed",
          expect.objectContaining({ referred_user_id: referredUserId })
        );
      });

      it("never gives back commission it already took back", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 0,
          commissionAmount: 500,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      });

      it.each([
        { paymentAmountRefunded: 0, expectedUpdates: [] },
        { paymentAmountRefunded: 1, expectedUpdates: [{ amountRefunded: 1 }] },
        { paymentAmountRefunded: 34, expectedUpdates: [{ amountRefunded: 2 }] },
        { paymentAmountRefunded: 1000, expectedUpdates: [{ amountRefunded: 50 }] }
      ])(
        "keeps a 61 cent commission on a 1234 cent payment at its share of what is left after a $paymentAmountRefunded cent refund, rounded down",
        async ({ paymentAmountRefunded, expectedUpdates }) => {
          const { service, payment, stripeTransactionRepository } = setup({
            hasCommission: true,
            paymentAmount: 1234,
            paymentAmountRefunded,
            commissionAmount: 61
          });

          await service.syncCommission(payment.id, "refund");

          expect(stripeTransactionRepository.updateById.mock.calls.map(([, update]) => update)).toEqual(expectedUpdates);
        }
      );

      it("takes back in proportion to the stored commission, whatever rate it was granted at", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 5000,
          commissionAmount: 1000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500 });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), expect.anything());
      });

      it("never takes back more than the commission", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 12000,
          commissionAmount: 500
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500, status: "refunded" });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), expect.anything());
      });

      it("takes back the whole commission when the payer lost a dispute", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentDisputeLostAt: new Date(),
          commissionAmount: 500
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500, status: "refunded" });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), {
          currency: "usd",
          transactionId: commission.id,
          refundedBefore: 0,
          refundedAfter: 500
        });
        expect(analyticsService.track).toHaveBeenCalledWith(
          affiliate.userId,
          "affiliate_commission_reversed",
          expect.objectContaining({ reason: "dispute_lost" })
        );
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", reason: "dispute_lost" }));
      });

      it("takes back the rest of a partly refunded payment's commission when the payer then lost a dispute", async () => {
        const { service, payment, affiliate, commission, refillService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          paymentDisputeLostAt: new Date(),
          commissionAmount: 500,
          commissionAmountRefunded: 200
        });

        await service.syncCommission(payment.id, "dispute");

        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(300, expect.objectContaining({ userId: affiliate.userId }), {
          currency: "usd",
          transactionId: commission.id,
          refundedBefore: 200,
          refundedAfter: 500
        });
      });

      it("still takes back the commission of an affiliate who was revoked since", async () => {
        const { service, payment, affiliate, refillService } = setup({
          hasCommission: true,
          affiliateRevokedAt: new Date().toISOString(),
          paymentAmount: 10000,
          paymentAmountRefunded: 10000,
          commissionAmount: 500
        });

        await service.syncCommission(payment.id, "refund");

        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), expect.anything());
      });

      it("still takes back the commission while the affiliate program flag is off", async () => {
        const { service, payment, affiliate, refillService, featureFlagsService } = setup({
          hasCommission: true,
          isProgramEnabled: false,
          paymentAmount: 10000,
          paymentAmountRefunded: 10000,
          commissionAmount: 500
        });

        await service.syncCommission(payment.id, "refund");

        expect(featureFlagsService.isEnabled).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.objectContaining({ userId: affiliate.userId }), expect.anything());
      });

      it("records the reversal before reducing the affiliate's wallet", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentAmountRefunded: 4000
        });

        await service.syncCommission(payment.id, "refund");

        expect(stripeTransactionRepository.updateById.mock.invocationCallOrder[0]).toBeLessThan(refillService.reduceWalletBalance.mock.invocationCallOrder[0]);
      });

      it("logs the part of the reversal the affiliate's balance could no longer cover", async () => {
        const { service, payment, logger } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 10000,
          commissionAmount: 500,
          shortfallCents: 120
        });

        await service.syncCommission(payment.id, "refund");

        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", amountCents: 500, shortfallCents: 120 }));
      });

      it("rethrows a failed wallet reduction so the job retries without reporting a reversal", async () => {
        const { service, payment, refillService, analyticsService } = setup({ hasCommission: true, paymentAmountRefunded: 4000 });
        const error = new Error("signer unavailable");
        refillService.reduceWalletBalance.mockRejectedValue(error);

        await expect(service.syncCommission(payment.id, "refund")).rejects.toBe(error);

        expect(analyticsService.track).not.toHaveBeenCalled();
      });
    });

    describe("when the disputed funds of the referred payment are withdrawn", () => {
      const WITHDRAWN_AT = new Date("2026-03-01T00:00:00Z");

      it("takes back the whole credited commission and holds it again until the dispute is decided", async () => {
        const { service, payment, affiliate, commission, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
          hasCommission: true,
          paymentDisputeOpenedAt: new Date("2026-02-28T00:00:00Z"),
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT
        });
        const heldCommission = generateDatabaseStripeTransaction({ type: "affiliate_commission", status: "pending" });
        stripeTransactionRepository.createAffiliateCommission.mockResolvedValue(heldCommission);

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 500, status: "refunded" });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(
          500,
          { userId: affiliate.userId, organizationId: commission.organizationId },
          { currency: "usd", transactionId: commission.id, refundedBefore: 0, refundedAfter: 500 }
        );
        expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith({
          userId: affiliate.userId,
          organizationId: commission.organizationId,
          amount: 500,
          amountRefunded: 0,
          sourceTransactionId: payment.id,
          sourceStripeChargeId: payment.stripeChargeId,
          createdAt: commission.createdAt,
          affiliateBonus: false
        });
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(affiliate.userId, "affiliate_commission_reversed", {
          amount_cents: 500,
          source_transaction_id: payment.id,
          referred_user_id: payment.userId,
          reason: "dispute_funds_withdrawn",
          affiliate_bonus: false
        });
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_HELD_FOR_DISPUTE",
          commissionId: heldCommission.id,
          reversedCommissionId: commission.id,
          affiliateUserId: affiliate.userId,
          sourceTransactionId: payment.id,
          amountCents: 500
        });
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", reason: "dispute_funds_withdrawn" }));
      });

      it("marks the credited commission taken back before holding it again", async () => {
        const { service, payment, stripeTransactionRepository } = setup({ hasCommission: true, paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById.mock.invocationCallOrder[0]).toBeLessThan(
          stripeTransactionRepository.createAffiliateCommission.mock.invocationCallOrder[0]
        );
      });

      it("holds again only what the affiliate's balance still covered", async () => {
        const { service, payment, stripeTransactionRepository, logger } = setup({
          hasCommission: true,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          shortfallCents: 120
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ amount: 500, amountRefunded: 120 })
        );
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_HELD_FOR_DISPUTE", amountCents: 380 }));
      });

      it("holds again only the part of a partly refunded payment's commission that was still credited", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentAmount: 10000,
          paymentAmountRefunded: 4000,
          commissionAmount: 500,
          commissionAmountRefunded: 200,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT
        });

        await service.syncCommission(payment.id, "dispute");

        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(300, expect.anything(), {
          currency: "usd",
          transactionId: commission.id,
          refundedBefore: 200,
          refundedAfter: 500
        });
        expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ amount: 500, amountRefunded: 200 })
        );
      });

      it("holds nothing again when the affiliate's balance covered none of what was taken back", async () => {
        const { service, payment, stripeTransactionRepository, logger } = setup({
          hasCommission: true,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          shortfallCents: 500
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_HELD_FOR_DISPUTE" }));
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", shortfallCents: 500 }));
      });

      it("takes nothing back again when a later sync finds the commission already taken back", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "refunded",
          commissionAmountRefunded: 500,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      });

      it("keeps the credited commission once the dispute closed in Console's favour after the withdrawal", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          paymentDisputeClosedAt: addSeconds(WITHDRAWN_AT, 60)
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
      });

      it("takes back the credited commission when the funds are withdrawn after an earlier dispute closed", async () => {
        const { service, payment, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          paymentDisputeClosedAt: subSeconds(WITHDRAWN_AT, 60)
        });

        await service.syncCommission(payment.id, "dispute");

        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.anything(), expect.anything());
        expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledOnce();
      });

      it("takes the commission back for good, holding nothing again, when the dispute was lost", async () => {
        const { service, payment, stripeTransactionRepository, refillService, logger } = setup({
          hasCommission: true,
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          paymentDisputeClosedAt: addSeconds(WITHDRAWN_AT, 60),
          paymentDisputeLostAt: addSeconds(WITHDRAWN_AT, 60)
        });

        await service.syncCommission(payment.id, "dispute");

        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.anything(), expect.anything());
        expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", reason: "dispute_lost" }));
      });

      it.each(["release", "dispute"] as const)("leaves a commission held past its hold as it is on a %s sync", async trigger => {
        const { service, payment, commission, stripeTransactionRepository, refillService, logger } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT
        });

        await service.syncCommission(payment.id, trigger);

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.topUpWallet).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith({
          event: "AFFILIATE_COMMISSION_RELEASE_DEFERRED",
          commissionId: commission.id,
          sourceTransactionId: payment.id,
          reason: "dispute_open"
        });
      });

      it("leaves a commission still in its hold as it is", async () => {
        const { service, payment, stripeTransactionRepository, refillService, analyticsService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS - 60),
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
        expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
        expect(analyticsService.track).not.toHaveBeenCalled();
      });

      it("credits the commission held for the dispute as soon as it closes in Console's favour", async () => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "pending",
          commissionAmountRefunded: 120,
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT,
          paymentDisputeClosedAt: addSeconds(WITHDRAWN_AT, 60)
        });

        await service.syncCommission(payment.id, "dispute");

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "succeeded", amountRefunded: 120 });
        expect(refillService.topUpWallet).toHaveBeenCalledWith(380, expect.anything(), expect.anything());
      });

      it("reports the reversal without reporting a new hold when another sync already recorded it", async () => {
        const { service, payment, stripeTransactionRepository, logger } = setup({ hasCommission: true, paymentDisputeFundsWithdrawnAt: WITHDRAWN_AT });
        stripeTransactionRepository.createAffiliateCommission.mockRejectedValue(createUniqueViolation("stripe_transactions_source_transaction_id_unique"));

        await service.syncCommission(payment.id, "dispute");

        expect(logger.warn).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_ALREADY_GRANTED", transactionId: payment.id });
        expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_HELD_FOR_DISPUTE" }));
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED" }));
      });
    });
  });

  describe("when the referral's first commission is held", () => {
    it("holds a $5 bonus next to the commission of the referral's first payment of $20 or more", async () => {
      const now = new Date("2026-06-10T12:00:00.000Z");
      const {
        service,
        payment,
        affiliate,
        affiliatePersonalOrganization,
        referral,
        bonus,
        stripeTransactionRepository,
        referralRepository,
        jobQueueService,
        refillService,
        analyticsService,
        logger
      } = setup({ isFirstCommission: true, paymentAmount: 2000, now });
      const releasesAt = addSeconds(now, HOLD_SECONDS);

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.markFirstCommission).toHaveBeenCalledWith(referral.id, expect.any(Date));
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith({
        userId: affiliate.userId,
        organizationId: affiliatePersonalOrganization.id,
        amount: 500,
        amountRefunded: 0,
        sourceTransactionId: payment.id,
        sourceStripeChargeId: payment.stripeChargeId,
        createdAt: now,
        affiliateBonus: true
      });
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "release" }), {
        startAfter: expect.any(Date)
      });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_bonus_held", {
        bonus_cents: 500,
        source_transaction_id: payment.id,
        referred_user_id: payment.userId,
        releases_at: releasesAt.toISOString()
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_BONUS_HELD",
        commissionId: bonus.id,
        affiliateUserId: affiliate.userId,
        sourceTransactionId: payment.id,
        amountCents: 500,
        grossAmountCents: 500,
        releasesAt
      });
    });

    it("decides the first commission under the affiliate row lock, taken after the payment row lock", async () => {
      const { service, payment, affiliate, referral, stripeTransactionRepository, affiliateRepository, referralRepository } = setup({
        isFirstCommission: true
      });

      await service.syncCommission(payment.id, "settlement");

      expect(affiliateRepository.lockById).toHaveBeenCalledWith(affiliate.id);
      expect(referralRepository.findByIdFresh).toHaveBeenCalledWith(referral.id);
      expect(stripeTransactionRepository.findOneByAndLock.mock.invocationCallOrder[0]).toBeLessThan(affiliateRepository.lockById.mock.invocationCallOrder[0]);
      expect(affiliateRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(referralRepository.findByIdFresh.mock.invocationCallOrder[0]);
      expect(referralRepository.findByIdFresh.mock.invocationCallOrder[0]).toBeLessThan(
        stripeTransactionRepository.createAffiliateCommission.mock.invocationCallOrder[0]
      );
    });

    it("holds no bonus on a first payment below $20, yet counts it as the referral's first commission", async () => {
      const { service, payment, affiliate, referral, stripeTransactionRepository, referralRepository, logger } = setup({
        isFirstCommission: true,
        paymentAmount: 1999
      });

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.markFirstCommission).toHaveBeenCalledWith(referral.id, expect.any(Date));
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ affiliateBonus: true }));
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_BONUS_SKIPPED",
        transactionId: payment.id,
        affiliateUserId: affiliate.userId,
        reason: "bonus_below_min_payment"
      });
    });

    it.each([
      { reason: "bonus_disabled", input: { bonusAmountConfig: 0 } },
      { reason: "bonus_cap_reached", input: { bonusesThisMonth: 10 } },
      { reason: "bonus_cap_reached", input: { bonusMonthlyCap: 0 } },
      { reason: "nothing_left_to_grant", input: { bonusAmountConfig: 1, paymentAmountRefunded: 5000 } }
    ])("holds only the commission when the bonus is skipped as $reason", async ({ reason, input }) => {
      const { service, payment, affiliate, stripeTransactionRepository, logger } = setup({ isFirstCommission: true, ...input });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ affiliateBonus: true }));
      expect(logger.info).toHaveBeenCalledWith({ event: "AFFILIATE_BONUS_SKIPPED", transactionId: payment.id, affiliateUserId: affiliate.userId, reason });
    });

    it("holds a bonus while the affiliate is one bonus under the monthly cap", async () => {
      const { service, payment, stripeTransactionRepository } = setup({ isFirstCommission: true, bonusesThisMonth: 9 });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(expect.objectContaining({ affiliateBonus: true }));
    });

    it("counts the affiliate's bonuses since the start of the month in UTC", async () => {
      const { service, payment, affiliate, stripeTransactionRepository } = setup({
        isFirstCommission: true,
        now: new Date("2026-12-01T03:00:00.000Z")
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.countAffiliateBonusesSince).toHaveBeenCalledWith(affiliate.userId, new Date("2026-12-01T00:00:00.000Z"));
    });

    it("dates the bonus at the moment its monthly cap was checked", async () => {
      const now = new Date("2026-12-01T03:00:00.000Z");
      const { service, payment, stripeTransactionRepository } = setup({ isFirstCommission: true, now });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(expect.objectContaining({ affiliateBonus: true, createdAt: now }));
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(expect.not.objectContaining({ createdAt: expect.anything() }));
    });

    it("holds only the payer's share still paid of the bonus of a partly refunded payment", async () => {
      const { service, payment, affiliate, stripeTransactionRepository, analyticsService } = setup({
        isFirstCommission: true,
        paymentAmount: 10000,
        paymentAmountRefunded: 4000
      });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledWith(
        expect.objectContaining({ affiliateBonus: true, amount: 500, amountRefunded: 200 })
      );
      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_bonus_held", expect.objectContaining({ bonus_cents: 300 }));
    });

    it("holds no bonus on a later payment of the referral", async () => {
      const { service, payment, stripeTransactionRepository, referralRepository, logger } = setup({ isFirstCommission: false });

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.markFirstCommission).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ affiliateBonus: true }));
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_BONUS_SKIPPED" }));
    });

    it("holds no bonus when another sync counted its own payment as the referral's first commission", async () => {
      const { service, payment, stripeTransactionRepository } = setup({ isFirstCommission: true, isFirstCommissionMarked: false });

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ affiliateBonus: true }));
    });

    it("holds no bonus when the referral can no longer be read under the affiliate row lock", async () => {
      const { service, payment, stripeTransactionRepository, referralRepository } = setup({ isFirstCommission: true });
      referralRepository.findByIdFresh.mockResolvedValue(undefined);

      await service.syncCommission(payment.id, "settlement");

      expect(referralRepository.markFirstCommission).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ affiliateBonus: true }));
    });

    it("treats a bonus that another sync recorded first as already held", async () => {
      const { service, payment, commission, stripeTransactionRepository, analyticsService, logger } = setup({ isFirstCommission: true });
      stripeTransactionRepository.createAffiliateCommission.mockImplementation(async created => {
        if (created.affiliateBonus) throw createUniqueViolation("stripe_transactions_source_transaction_id_unique");
        return { ...commission, ...created };
      });

      await expect(service.syncCommission(payment.id, "settlement")).resolves.toBeUndefined();

      expect(analyticsService.track).not.toHaveBeenCalledWith(expect.anything(), "affiliate_bonus_held", expect.anything());
      expect(logger.warn).toHaveBeenCalledWith({ event: "AFFILIATE_COMMISSION_ALREADY_GRANTED", transactionId: payment.id });
    });

    it("leaves the referral's first commission unclaimed when the payment is skipped", async () => {
      const { service, payment, stripeTransactionRepository, affiliateRepository, referralRepository } = setup({
        isFirstCommission: true,
        sharesPaymentMethod: true
      });

      await service.syncCommission(payment.id, "settlement");

      expect(affiliateRepository.lockById).not.toHaveBeenCalled();
      expect(referralRepository.markFirstCommission).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.createAffiliateCommission).not.toHaveBeenCalled();
    });
  });

  describe("when a held bonus comes due", () => {
    it("credits the held bonus once the referred user has consumed $20 since the referral", async () => {
      const now = new Date("2026-05-20T08:00:00.000Z");
      const { service, payment, affiliate, bonus, stripeTransactionRepository, refillService, referredUsageService } = setup({
        hasBonus: true,
        referredAt: "2026-04-15T10:00:00.000Z",
        now
      });

      await service.syncCommission(payment.id, "release");

      expect(referredUsageService.hasConsumedAtLeast).toHaveBeenCalledWith(payment.userId, { since: new Date("2026-04-15T10:00:00.000Z"), until: now }, 2000);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "succeeded", amountRefunded: 0 });
      expect(refillService.topUpWallet).toHaveBeenCalledExactlyOnceWith(
        500,
        { userId: affiliate.userId, organizationId: bonus.organizationId },
        { endTrial: false, liftAbuseLock: false, payment: { source: "affiliate_commission", transactionId: bonus.id, currency: "usd" } }
      );
    });

    it.each([
      { consumedCents: 2499, isCredited: false },
      { consumedCents: 2500, isCredited: true }
    ])(
      "counts only usage beyond a 500 cent referral trial credit, so $consumedCents cents of usage credits the bonus: $isCredited",
      async ({ consumedCents, isCredited }) => {
        const { service, payment, refillService } = setup({ hasBonus: true, referralTrialCreditsCents: 500, referredUserConsumedCents: consumedCents });

        await service.syncCommission(payment.id, "release");

        expect(refillService.topUpWallet).toHaveBeenCalledTimes(isCredited ? 1 : 0);
      }
    );

    it("credits both the commission and the bonus when the hold ends", async () => {
      const { service, payment, commission, bonus, refillService } = setup({ hasCommission: true, commissionStatus: "pending", hasBonus: true });

      await service.syncCommission(payment.id, "release");

      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        500,
        expect.anything(),
        expect.objectContaining({ payment: expect.objectContaining({ transactionId: commission.id }) })
      );
      expect(refillService.topUpWallet).toHaveBeenCalledWith(
        500,
        expect.anything(),
        expect.objectContaining({ payment: expect.objectContaining({ transactionId: bonus.id }) })
      );
    });

    it("counts only the usage up to the close of the commission window when the check runs after it", async () => {
      const { service, payment, bonus, stripeTransactionRepository, refillService, referredUsageService } = setup({
        hasBonus: true,
        referredAt: "2026-04-15T10:00:00.000Z",
        now: new Date("2026-07-20T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(referredUsageService.hasConsumedAtLeast).toHaveBeenCalledWith(
        payment.userId,
        { since: new Date("2026-04-15T10:00:00.000Z"), until: new Date("2026-07-15T10:00:00.000Z") },
        2000
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "succeeded", amountRefunded: 0 });
      expect(refillService.topUpWallet).toHaveBeenCalledOnce();
    });

    it("reads the referred user's usage before taking the payment lock", async () => {
      const { service, payment, stripeTransactionRepository, referredUsageService } = setup({ hasBonus: true });

      await service.syncCommission(payment.id, "release");

      expect(referredUsageService.hasConsumedAtLeast.mock.invocationCallOrder[0]).toBeLessThan(
        stripeTransactionRepository.findOneByAndLock.mock.invocationCallOrder[0]
      );
    });

    it("rechecks the usage a day later while it is below the minimum and the commission window is open", async () => {
      const now = new Date("2026-07-15T09:59:59.999Z");
      const { service, payment, bonus, stripeTransactionRepository, refillService, jobQueueService, logger } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        now
      });

      await service.syncCommission(payment.id, "release");

      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "bonus_usage" }), {
        startAfter: addDays(now, 1)
      });
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_BONUS_RELEASE_DEFERRED",
        commissionId: bonus.id,
        sourceTransactionId: payment.id,
        reason: "usage_below_minimum",
        recheckAt: addDays(now, 1)
      });
    });

    it("cancels the bonus without touching the commission once the commission window closes below the minimum usage", async () => {
      const { service, payment, affiliate, bonus, stripeTransactionRepository, refillService, jobQueueService, analyticsService, logger } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        now: new Date("2026-07-15T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "canceled", amountRefunded: 500 });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_canceled", {
        amount_cents: 500,
        source_transaction_id: payment.id,
        reason: "bonus_usage_not_met",
        affiliate_bonus: true
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_CANCELED",
        commissionId: bonus.id,
        sourceTransactionId: payment.id,
        reason: "bonus_usage_not_met",
        affiliateBonus: true
      });
    });

    it.each([
      { case: "has not processed the whole UTC day the window closes on", isUsageIndexed: false as const },
      { case: "cannot tell how far it has indexed", isUsageIndexed: "error" as const }
    ])("rechecks the bonus instead of canceling it below the minimum usage while the chain index $case", async ({ isUsageIndexed }) => {
      const now = new Date("2026-07-15T10:00:00.000Z");
      const { service, payment, bonus, stripeTransactionRepository, referredUsageService, jobQueueService, logger } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        isUsageIndexed,
        now
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(referredUsageService.isIndexedThroughUtcDayOf).toHaveBeenCalledWith(new Date("2026-07-15T10:00:00.000Z"));
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "bonus_usage" }), {
        startAfter: addDays(now, 1)
      });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "AFFILIATE_BONUS_RELEASE_DEFERRED", commissionId: bonus.id, reason: "usage_unchecked" })
      );
    });

    it("logs a failed read of how far the chain index has indexed", async () => {
      const { service, payment, bonus, logger } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        isUsageIndexed: "error",
        now: new Date("2026-07-15T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(logger.error).toHaveBeenCalledWith({
        event: "AFFILIATE_BONUS_USAGE_READ_FAILED",
        commissionId: bonus.id,
        sourceTransactionId: payment.id,
        error: expect.any(Error)
      });
    });

    it("does not check how far the chain index has indexed while the commission window is open", async () => {
      const { service, payment, referredUsageService } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        now: new Date("2026-07-15T09:59:59.999Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(referredUsageService.isIndexedThroughUtcDayOf).not.toHaveBeenCalled();
    });

    it("confirms the chain index processed the window's closing day before reading the usage that decides a cancel", async () => {
      const { service, payment, bonus, stripeTransactionRepository, referredUsageService } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        now: new Date("2026-07-15T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(referredUsageService.isIndexedThroughUtcDayOf.mock.invocationCallOrder[0]).toBeLessThan(
        referredUsageService.hasConsumedAtLeast.mock.invocationCallOrder[0]
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "canceled", amountRefunded: 500 });
    });

    it("credits a bonus whose minimum usage was met by the window's close while the chain index is still behind it", async () => {
      const { service, payment, bonus, stripeTransactionRepository, refillService } = setup({
        hasBonus: true,
        hasConsumedBonusUsage: true,
        isUsageIndexed: false,
        referredAt: "2026-04-15T10:00:00.000Z",
        now: new Date("2026-07-15T10:00:00.000Z")
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "succeeded", amountRefunded: 0 });
      expect(refillService.topUpWallet).toHaveBeenCalledOnce();
    });

    it("reports a released bonus apart from the commission", async () => {
      const { service, payment, affiliate, bonus, analyticsService, logger } = setup({ hasBonus: true });

      await service.syncCommission(payment.id, "release");

      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_released", {
        amount_cents: 500,
        source_transaction_id: payment.id,
        referred_user_id: payment.userId,
        affiliate_bonus: true
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_RELEASED",
        commissionId: bonus.id,
        affiliateUserId: affiliate.userId,
        sourceTransactionId: payment.id,
        amountCents: 500,
        affiliateBonus: true
      });
    });

    it("credits the commission and rechecks the bonus a day later when the chain index cannot be read", async () => {
      const now = new Date("2026-07-15T09:00:00.000Z");
      const { service, payment, commission, bonus, refillService, referredUsageService, jobQueueService, logger } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        hasBonus: true,
        now
      });
      const error = new Error("chain index unavailable");
      referredUsageService.hasConsumedAtLeast.mockRejectedValue(error);

      await service.syncCommission(payment.id, "release");

      expect(refillService.topUpWallet).toHaveBeenCalledExactlyOnceWith(
        500,
        expect.anything(),
        expect.objectContaining({ payment: expect.objectContaining({ transactionId: commission.id }) })
      );
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "bonus_usage" }), {
        startAfter: addDays(now, 1)
      });
      expect(logger.error).toHaveBeenCalledWith({ event: "AFFILIATE_BONUS_USAGE_READ_FAILED", commissionId: bonus.id, sourceTransactionId: payment.id, error });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "AFFILIATE_BONUS_RELEASE_DEFERRED", commissionId: bonus.id, reason: "usage_unchecked" })
      );
    });

    it.each([
      { case: "on a dispute sync during the hold", input: { paymentDisputeOpenedAt: subSeconds(new Date(), 600) } },
      {
        case: "once the dispute is lost after the hold",
        input: {
          commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
          paymentDisputeOpenedAt: subSeconds(new Date(), 600),
          paymentDisputeClosedAt: subSeconds(new Date(), 60),
          paymentDisputeLostAt: subSeconds(new Date(), 60)
        }
      }
    ])("does not read the referred user's usage $case", async ({ input }) => {
      const { service, payment, referredUsageService } = setup({ hasBonus: true, ...input });

      await service.syncCommission(payment.id, "dispute");

      expect(referredUsageService.hasConsumedAtLeast).not.toHaveBeenCalled();
    });

    it("syncs only the bonus on a usage recheck", async () => {
      const { service, payment, bonus, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        hasBonus: true
      });

      await service.syncCommission(payment.id, "bonus_usage");

      expect(stripeTransactionRepository.findAffiliateCommissionBySource).toHaveBeenCalledExactlyOnceWith(payment.id, { bonus: true });
      expect(stripeTransactionRepository.findAffiliateCommissionBySourceAndLock).toHaveBeenCalledExactlyOnceWith(payment.id, { bonus: true });
      expect(refillService.topUpWallet).toHaveBeenCalledExactlyOnceWith(
        500,
        expect.anything(),
        expect.objectContaining({ payment: expect.objectContaining({ transactionId: bonus.id }) })
      );
    });

    it("credits the held bonus as soon as a dispute closes in Console's favour once the hold is over", async () => {
      const { service, payment, bonus, refillService, referredUsageService } = setup({
        hasBonus: true,
        commissionCreatedAt: subSeconds(new Date(), HOLD_SECONDS + 60),
        paymentDisputeOpenedAt: subSeconds(new Date(), 600),
        paymentDisputeClosedAt: subSeconds(new Date(), 60)
      });

      await service.syncCommission(payment.id, "dispute");

      expect(referredUsageService.hasConsumedAtLeast).toHaveBeenCalled();
      expect(refillService.topUpWallet).toHaveBeenCalledExactlyOnceWith(
        500,
        expect.anything(),
        expect.objectContaining({ payment: expect.objectContaining({ transactionId: bonus.id }) })
      );
    });

    it("waits for a fresh usage read when the bonus row it read is not the one it locked", async () => {
      const { service, payment, stripeTransactionRepository, refillService, jobQueueService, logger } = setup({ hasBonus: true });
      const replacement = generateDatabaseStripeTransaction({
        type: "affiliate_commission",
        status: "pending",
        affiliateBonus: true,
        sourceTransactionId: payment.id
      });
      stripeTransactionRepository.findAffiliateCommissionBySourceAndLock.mockResolvedValue(replacement);

      await service.syncCommission(payment.id, "bonus_usage");

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).toHaveBeenCalledExactlyOnceWith(new SyncAffiliateCommission({ transactionId: payment.id, trigger: "bonus_usage" }), {
        startAfter: expect.any(Date)
      });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "AFFILIATE_BONUS_RELEASE_DEFERRED", commissionId: replacement.id, reason: "usage_unchecked" })
      );
    });

    it("waits for a fresh usage read when the bonus was not held yet as it read the usage", async () => {
      const { service, payment, bonus, stripeTransactionRepository, refillService, referredUsageService, logger } = setup({ hasBonus: true });
      stripeTransactionRepository.findAffiliateCommissionBySource.mockResolvedValue(undefined);

      await service.syncCommission(payment.id, "bonus_usage");

      expect(referredUsageService.hasConsumedAtLeast).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "AFFILIATE_BONUS_RELEASE_DEFERRED", commissionId: bonus.id, reason: "usage_unchecked" })
      );
    });

    it.each([
      { case: "on a refund sync", trigger: "refund" as const, input: {} },
      { case: "for a bonus no longer held", trigger: "release" as const, input: { bonusStatus: "canceled" as const } },
      { case: "without a bonus", trigger: "release" as const, input: { hasBonus: false, hasCommission: true, commissionStatus: "pending" as const } }
    ])("does not read the referred user's usage $case", async ({ trigger, input }) => {
      const { service, payment, referredUsageService } = setup({ hasBonus: true, ...input });

      await service.syncCommission(payment.id, trigger);

      expect(referredUsageService.hasConsumedAtLeast).not.toHaveBeenCalled();
    });

    it.each([
      { case: "the payer is no longer referred", input: { isReferred: false } },
      { case: "the team that paid is gone", input: { isOrganizationGone: true } }
    ])("cancels the held bonus when $case", async ({ input }) => {
      const { service, payment, bonus, stripeTransactionRepository, referredUsageService } = setup({ hasBonus: true, ...input });

      await service.syncCommission(payment.id, "release");

      expect(referredUsageService.hasConsumedAtLeast).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "canceled", amountRefunded: 500 });
    });

    it("cancels the held bonus when the payment can no longer be read before its lock", async () => {
      const { service, payment, bonus, stripeTransactionRepository } = setup({ hasBonus: true });
      stripeTransactionRepository.findById.mockResolvedValue(undefined);

      await service.syncCommission(payment.id, "release");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(bonus.id, { status: "canceled", amountRefunded: 500 });
    });
  });

  describe("when a payment with a bonus is refunded or disputed", () => {
    it("shrinks both the held commission and the held bonus in proportion to a refund", async () => {
      const { service, payment, commission, bonus, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        hasBonus: true,
        paymentAmount: 10000,
        paymentAmountRefunded: 4000
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 200 });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(bonus.id, { amountRefunded: 200 });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("reports a bonus taken back after its release apart from the commission", async () => {
      const { service, payment, affiliate, bonus, analyticsService, logger } = setup({
        hasBonus: true,
        bonusStatus: "succeeded",
        paymentAmount: 10000,
        paymentAmountRefunded: 4000
      });

      await service.syncCommission(payment.id, "refund");

      expect(analyticsService.track).toHaveBeenCalledWith(affiliate.userId, "affiliate_commission_reversed", {
        amount_cents: 200,
        source_transaction_id: payment.id,
        referred_user_id: payment.userId,
        reason: "refund",
        affiliate_bonus: true
      });
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "AFFILIATE_COMMISSION_REVERSED", commissionId: bonus.id, affiliateBonus: true })
      );
    });

    it("cancels both the held commission and the held bonus when the dispute is lost", async () => {
      const { service, payment, commission, bonus, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        hasBonus: true,
        paymentDisputeOpenedAt: subSeconds(new Date(), 600),
        paymentDisputeClosedAt: subSeconds(new Date(), 60),
        paymentDisputeLostAt: subSeconds(new Date(), 60)
      });

      await service.syncCommission(payment.id, "dispute");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "canceled", amountRefunded: 500 });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(bonus.id, { status: "canceled", amountRefunded: 500 });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it("holds the credited bonus again in the bonus lane while the disputed funds are withdrawn", async () => {
      const { service, payment, affiliate, bonus, stripeTransactionRepository } = setup({
        hasBonus: true,
        bonusStatus: "succeeded",
        paymentDisputeOpenedAt: subSeconds(new Date(), 600),
        paymentDisputeFundsWithdrawnAt: subSeconds(new Date(), 300)
      });

      await service.syncCommission(payment.id, "dispute");

      expect(stripeTransactionRepository.createAffiliateCommission).toHaveBeenCalledExactlyOnceWith({
        userId: affiliate.userId,
        organizationId: bonus.organizationId,
        amount: 500,
        amountRefunded: 0,
        sourceTransactionId: payment.id,
        sourceStripeChargeId: payment.stripeChargeId,
        createdAt: bonus.createdAt,
        affiliateBonus: true
      });
    });

    it("records a bonus as credited and takes back the refund when its release credit landed before its sync rolled back", async () => {
      const { service, payment, bonus, stripeTransactionRepository, refillService } = setup({
        hasBonus: true,
        paymentAmountRefunded: 10000,
        bonusReleaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(bonus.id, { status: "succeeded", amountRefunded: 0 });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(500, expect.anything(), expect.objectContaining({ transactionId: bonus.id }));
    });
  });

  function createUniqueViolation(constraintName: string) {
    const driverError = Object.assign(Object.create(PostgresError.prototype), {
      name: "PostgresError",
      code: "23505",
      constraint_name: constraintName,
      message: `duplicate key value violates unique constraint "${constraintName}"`
    });

    return new Error("Failed query: insert into stripe_transactions", { cause: driverError });
  }

  describe("when a release credit landed but its sync rolled back", () => {
    it.each(["refund", "dispute"] as const)("records the commission as credited and takes back the refunded share on a %s", async trigger => {
      const { service, payment, commission, stripeTransactionRepository, refillService, affiliate } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        commissionAmount: 500,
        paymentAmountRefunded: 10000,
        releaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, trigger);

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 0 });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500, status: "refunded" });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        500,
        { userId: affiliate.userId, organizationId: commission.organizationId },
        { currency: "usd", transactionId: commission.id, refundedBefore: 0, refundedAfter: 500 }
      );
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalledWith(commission.id, expect.objectContaining({ status: "canceled" }));
    });

    it("leaves a commission held for a dispute alone when the landed credit belongs to the commission it replaced", async () => {
      const { service, payment, commission, stripeTransactionRepository, refillService, logger } = setup({
        hasCommission: true,
        commissionStatus: "refunded",
        commissionAmount: 500,
        commissionAmountRefunded: 500,
        paymentDisputeOpenedAt: subSeconds(new Date(), 600),
        paymentDisputeFundsWithdrawnAt: subSeconds(new Date(), 300),
        releaseCredit: { status: "landed", amount: 500 }
      });
      const heldForDispute = generateDatabaseStripeTransaction({
        userId: commission.userId,
        type: "affiliate_commission",
        status: "pending",
        amount: 500,
        amountRefunded: 0,
        sourceTransactionId: payment.id,
        createdAt: commission.createdAt
      });
      stripeTransactionRepository.findAffiliateCommissionBySourceAndLock.mockResolvedValue(heldForDispute);

      await service.syncCommission(payment.id, "dispute");

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: "AFFILIATE_COMMISSION_RELEASE_RECOVERED" }));
    });

    it("keeps the share the release trimmed off as already not credited", async () => {
      const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        commissionAmount: 500,
        commissionAmountRefunded: 200,
        paymentAmountRefunded: 10000,
        releaseCredit: { status: "landed", amount: 300 }
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 200 });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        300,
        expect.anything(),
        expect.objectContaining({ refundedBefore: 200, refundedAfter: 500 })
      );
    });

    it("records the commission as credited without crediting it again or canceling it when the release retries after a revocation", async () => {
      const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        affiliateRevokedAt: new Date().toISOString(),
        releaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, "release");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledTimes(1);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 0 });
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("takes back the share a refund trimmed off the held row before the release retried", async () => {
      const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        commissionAmount: 500,
        commissionAmountRefunded: 250,
        paymentAmountRefunded: 5000,
        releaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, "release");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 0 });
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 250 });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
        250,
        expect.anything(),
        expect.objectContaining({ refundedBefore: 0, refundedAfter: 250 })
      );
      expect(refillService.topUpWallet).not.toHaveBeenCalled();
    });

    it.each(["release", "refund"] as const)(
      "takes back the whole credit from a commission a full refund canceled before its credit was seen, on a %s",
      async trigger => {
        const { service, payment, commission, stripeTransactionRepository, refillService } = setup({
          hasCommission: true,
          commissionStatus: "canceled",
          commissionAmount: 500,
          commissionAmountRefunded: 500,
          paymentAmountRefunded: 10000,
          releaseCredit: { status: "landed", amount: 500 }
        });

        await service.syncCommission(payment.id, trigger);

        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { status: "succeeded", amountRefunded: 0 });
        expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(commission.id, { amountRefunded: 500, status: "refunded" });
        expect(refillService.reduceWalletBalance).toHaveBeenCalledWith(
          500,
          expect.anything(),
          expect.objectContaining({ refundedBefore: 0, refundedAfter: 500 })
        );
      }
    );

    it("leaves a canceled commission alone when no release credit exists", async () => {
      const { service, payment, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "canceled",
        commissionAmount: 500,
        commissionAmountRefunded: 500,
        paymentAmountRefunded: 10000
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("takes back a refund from an already credited commission the usual way, without recording it as credited again", async () => {
      const { service, payment, commission, stripeTransactionRepository } = setup({
        hasCommission: true,
        commissionStatus: "succeeded",
        commissionAmountRefunded: 100,
        paymentAmountRefunded: 10000,
        releaseCredit: { status: "landed", amount: 400 }
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 500, status: "refunded" });
    });

    it("throws so the job retries while the release credit is still in flight", async () => {
      const { service, payment, stripeTransactionRepository, refillService } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        paymentAmountRefunded: 10000,
        releaseCredit: { status: "pending", amount: 500 }
      });

      await expect(service.syncCommission(payment.id, "refund")).rejects.toThrow("still in flight");
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("reads the release credit before taking the payment lock", async () => {
      const { service, payment, stripeTransactionRepository, paymentCreditRepository } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        releaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, "refund");

      expect(paymentCreditRepository.findByTransactionId.mock.invocationCallOrder[0]).toBeLessThan(
        stripeTransactionRepository.findOneByAndLock.mock.invocationCallOrder[0]
      );
    });

    it("looks for the release credit of the percentage commission", async () => {
      const { service, payment, stripeTransactionRepository } = setup({
        hasCommission: true,
        commissionStatus: "pending",
        releaseCredit: { status: "landed", amount: 500 }
      });

      await service.syncCommission(payment.id, "refund");

      expect(stripeTransactionRepository.findAffiliateCommissionBySource).toHaveBeenCalledWith(payment.id, { bonus: false });
    });

    it("does not look for a release credit when settling a payment", async () => {
      const { service, payment, stripeTransactionRepository } = setup();

      await service.syncCommission(payment.id, "settlement");

      expect(stripeTransactionRepository.findAffiliateCommissionBySource).not.toHaveBeenCalled();
    });
  });

  describe("reverseCommissionsOfDeletedPayment", () => {
    it("takes back 200 of a 500 cent credited commission when 40% of the charge is refunded", async () => {
      const { service, affiliate, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService, logger, txService } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 4000 });

      expect(txService.transaction).toHaveBeenCalledOnce();
      expect(stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock).toHaveBeenCalledExactlyOnceWith(commission.sourceStripeChargeId);
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 200 });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(
        200,
        { userId: affiliate.userId, organizationId: commission.organizationId },
        { currency: "usd", transactionId: commission.id, refundedBefore: 0, refundedAfter: 200 }
      );
      expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(affiliate.userId, "affiliate_commission_reversed", {
        amount_cents: 200,
        source_transaction_id: null,
        referred_user_id: null,
        reason: "refund",
        affiliate_bonus: false
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_REVERSED",
        commissionId: commission.id,
        affiliateUserId: affiliate.userId,
        sourceTransactionId: null,
        amountCents: 200,
        totalReversedCents: 200,
        shortfallCents: 0,
        reason: "refund",
        affiliateBonus: false
      });
    });

    it("takes back the whole credited commission and marks it refunded when the dispute is lost", async () => {
      const { service, affiliate, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 500, status: "refunded" });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(500, expect.objectContaining({ userId: affiliate.userId }), {
        currency: "usd",
        transactionId: commission.id,
        refundedBefore: 0,
        refundedAfter: 500
      });
      expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(
        affiliate.userId,
        "affiliate_commission_reversed",
        expect.objectContaining({ amount_cents: 500, reason: "dispute_lost" })
      );
    });

    it("takes back only what an earlier refund left with the affiliate", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500, amountRefunded: 200 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 10000 });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 500, status: "refunded" });
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(300, expect.anything(), {
        currency: "usd",
        transactionId: commission.id,
        refundedBefore: 200,
        refundedAfter: 500
      });
    });

    it("takes back nothing more when the same refund is delivered again", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500, amountRefunded: 200 }]
      });

      await service.reverseCommissionsOfDeletedPayment(orphanedCommissions[0].sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 4000 });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
    });

    it("takes nothing back from a commission whose affiliate account is gone", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500, userId: null }]
      });

      await service.reverseCommissionsOfDeletedPayment(orphanedCommissions[0].sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("shrinks a held commission to the share still paid without touching the affiliate's balance", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 4000 });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { amountRefunded: 200 });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_HOLD_REDUCED",
        commissionId: commission.id,
        sourceTransactionId: null,
        amountCents: 300,
        reason: "refund"
      });
    });

    it("cancels a held commission when the dispute is lost", async () => {
      const { service, affiliate, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(affiliate.userId, "affiliate_commission_canceled", {
        amount_cents: 500,
        source_transaction_id: null,
        reason: "dispute_lost",
        affiliate_bonus: false
      });
      expect(logger.info).toHaveBeenCalledWith({
        event: "AFFILIATE_COMMISSION_CANCELED",
        commissionId: commission.id,
        sourceTransactionId: null,
        reason: "dispute_lost",
        affiliateBonus: false
      });
    });

    it("cancels a held commission once the charge is fully refunded", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, analyticsService } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500, amountRefunded: 200 }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 10000 });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
      expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        "affiliate_commission_canceled",
        expect.objectContaining({ amount_cents: 300, reason: "refund" })
      );
    });

    it("settles every commission earned on the charge, leaving the ones already taken back alone", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService } = setup({
        orphanedCommissions: [
          { status: "refunded", amount: 500, amountRefunded: 500 },
          { status: "pending", amount: 500 }
        ]
      });
      const [, heldAgain] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(heldAgain.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(heldAgain.id, { status: "canceled", amountRefunded: 500 });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("takes a refund back from a held commission whose release credit landed before its sync rolled back", async () => {
      const { service, affiliate, orphanedCommissions, stripeTransactionRepository, refillService, analyticsService, logger } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500, releaseCredit: { status: "landed", amount: 500 } }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 4000 });

      expect(stripeTransactionRepository.find).toHaveBeenCalledExactlyOnceWith({
        type: "affiliate_commission",
        sourceStripeChargeId: commission.sourceStripeChargeId,
        sourceTransactionId: null
      });
      expect(stripeTransactionRepository.updateById.mock.calls).toEqual([
        [commission.id, { status: "succeeded", amountRefunded: 0 }],
        [commission.id, { amountRefunded: 200 }]
      ]);
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(
        200,
        { userId: affiliate.userId, organizationId: commission.organizationId },
        { currency: "usd", transactionId: commission.id, refundedBefore: 0, refundedAfter: 200 }
      );
      expect(analyticsService.track).toHaveBeenCalledExactlyOnceWith(
        affiliate.userId,
        "affiliate_commission_reversed",
        expect.objectContaining({ amount_cents: 200, reason: "refund" })
      );
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith({
        event: "AFFILIATE_COMMISSION_RELEASE_RECOVERED",
        commissionId: commission.id,
        sourceTransactionId: null,
        amountCents: 500,
        trigger: "refund"
      });
    });

    it("takes back only what was credited when a refund had shrunk the hold before its release landed", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500, amountRefunded: 200, releaseCredit: { status: "landed", amount: 300 } }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 10000 });

      expect(stripeTransactionRepository.updateById.mock.calls).toEqual([
        [commission.id, { status: "succeeded", amountRefunded: 200 }],
        [commission.id, { amountRefunded: 500, status: "refunded" }]
      ]);
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(300, expect.anything(), {
        currency: "usd",
        transactionId: commission.id,
        refundedBefore: 200,
        refundedAfter: 500
      });
    });

    it("takes back the whole credit of a canceled commission whose release had landed when the dispute is lost", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, logger } = setup({
        orphanedCommissions: [{ status: "canceled", amount: 500, amountRefunded: 500, releaseCredit: { status: "landed", amount: 500 } }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById.mock.calls).toEqual([
        [commission.id, { status: "succeeded", amountRefunded: 0 }],
        [commission.id, { amountRefunded: 500, status: "refunded" }]
      ]);
      expect(refillService.reduceWalletBalance).toHaveBeenCalledExactlyOnceWith(500, expect.anything(), {
        currency: "usd",
        transactionId: commission.id,
        refundedBefore: 0,
        refundedAfter: 500
      });
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ event: "AFFILIATE_COMMISSION_RELEASE_RECOVERED", trigger: "dispute_lost" })
      );
    });

    it("leaves a canceled commission that was never credited alone", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, logger } = setup({
        orphanedCommissions: [{ status: "canceled", amount: 500, amountRefunded: 500 }]
      });

      await service.reverseCommissionsOfDeletedPayment(orphanedCommissions[0].sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("does not record the release again for a commission already credited", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, logger } = setup({
        orphanedCommissions: [{ status: "succeeded", amount: 500, amountRefunded: 200, releaseCredit: { status: "landed", amount: 500 } }]
      });

      await service.reverseCommissionsOfDeletedPayment(orphanedCommissions[0].sourceStripeChargeId!, { reason: "refund", amount: 10000, amountRefunded: 4000 });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("throws so the job retries while the outcome of a held commission's release credit is unknown", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, paymentCreditService, refillService } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500, releaseCredit: { status: "pending", amount: 500 } }]
      });
      paymentCreditService.hasLanded.mockRejectedValue(createHttpError(503, "The payment's credit may still be landing"));

      await expect(service.reverseCommissionsOfDeletedPayment(orphanedCommissions[0].sourceStripeChargeId!, { reason: "dispute_lost" })).rejects.toThrow(
        "may still be landing"
      );
      expect(stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
    });

    it("cancels a held commission without a debit when the release credit a failed release left behind never landed", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, refillService, logger } = setup({
        orphanedCommissions: [{ status: "pending", amount: 500, releaseCredit: { status: "pending", amount: 500 } }]
      });
      const [commission] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(commission.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).toHaveBeenCalledExactlyOnceWith(commission.id, { status: "canceled", amountRefunded: 500 });
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("settles each release credit, then reads the landed ones, before taking the commission locks", async () => {
      const { service, orphanedCommissions, stripeTransactionRepository, paymentCreditRepository, paymentCreditService } = setup({
        orphanedCommissions: [
          { status: "pending", amount: 500 },
          { status: "pending", amount: 500, releaseCredit: { status: "landed", amount: 500 } }
        ]
      });
      const [, credited] = orphanedCommissions;

      await service.reverseCommissionsOfDeletedPayment(credited.sourceStripeChargeId!, { reason: "dispute_lost" });

      expect(paymentCreditService.hasLanded.mock.calls).toEqual(orphanedCommissions.map(commission => [commission.id]));
      expect(paymentCreditRepository.findByTransactionId.mock.calls).toEqual([[credited.id]]);
      expect(paymentCreditService.hasLanded.mock.invocationCallOrder[1]).toBeLessThan(paymentCreditRepository.findByTransactionId.mock.invocationCallOrder[0]);
      expect(paymentCreditRepository.findByTransactionId.mock.invocationCallOrder[0]).toBeLessThan(
        stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock.mock.invocationCallOrder[0]
      );
    });

    it("does nothing when no commission was earned on the charge", async () => {
      const { service, stripeTransactionRepository, refillService, analyticsService } = setup({ orphanedCommissions: [] });

      await service.reverseCommissionsOfDeletedPayment("ch_without_commission", { reason: "dispute_lost" });

      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      expect(refillService.reduceWalletBalance).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  function setup(
    input: {
      paymentAmount?: number;
      paymentAmountRefunded?: number;
      paymentDisputeOpenedAt?: Date;
      paymentDisputeClosedAt?: Date;
      paymentDisputeFundsWithdrawnAt?: Date;
      paymentDisputeLostAt?: Date;
      commissionCreatedAt?: Date;
      paymentStatus?: StripeTransactionOutput["status"];
      paymentType?: StripeTransactionOutput["type"];
      paymentCreatedAt?: Date;
      referredAt?: ReferralOutput["createdAt"];
      affiliateRevokedAt?: AffiliateOutput["revokedAt"];
      affiliateAbuseLockedAt?: Date;
      affiliateAbuseLockedAtCredit?: Date;
      affiliateHasWallet?: boolean;
      isReferred?: boolean;
      isProgramEnabled?: boolean;
      sharesPaymentMethod?: boolean;
      hasCommission?: boolean;
      paymentOrganization?: OrganizationOutput;
      isOrganizationGone?: boolean;
      isAffiliateUserGone?: boolean;
      commissionAmount?: number;
      isAffiliateAccountGone?: boolean;
      commissionAmountRefunded?: number;
      commissionStatus?: StripeTransactionOutput["status"];
      isAffiliateGone?: boolean;
      hasPaymentCredit?: boolean;
      paymentCreditStatus?: PaymentCreditOutput["status"];
      releaseCredit?: { status: PaymentCreditOutput["status"]; amount: number };
      holdSeconds?: number;
      shortfallCents?: number;
      orphanedCommissions?: Array<Partial<StripeTransactionOutput> & { releaseCredit?: { status: PaymentCreditOutput["status"]; amount: number } }>;
      isFirstCommission?: boolean;
      isFirstCommissionMarked?: boolean;
      bonusAmountConfig?: number;
      bonusMonthlyCap?: number;
      bonusesThisMonth?: number;
      hasBonus?: boolean;
      bonusStatus?: StripeTransactionOutput["status"];
      bonusAmountRefunded?: number;
      bonusReleaseCredit?: { status: PaymentCreditOutput["status"]; amount: number };
      hasConsumedBonusUsage?: boolean;
      referredUserConsumedCents?: number;
      referralTrialCreditsCents?: number;
      isUsageIndexed?: boolean | "error";
      now?: Date;
    } = {}
  ) {
    if (input.now) {
      vi.useFakeTimers({ now: input.now, toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
    }
    const affiliate = createAffiliate({ revokedAt: input.affiliateRevokedAt ?? null });
    const affiliatePersonalOrganization = createOrganization({ type: "personal", createdByUserId: affiliate.userId });
    const payerUserId = faker.string.uuid();
    const paymentOrganization = input.paymentOrganization ?? createOrganization({ type: "personal", createdByUserId: payerUserId });
    const payment = generateDatabaseStripeTransaction({
      userId: payerUserId,
      type: input.paymentType ?? "payment_intent",
      status: input.paymentStatus ?? "succeeded",
      amount: input.paymentAmount ?? 10000,
      amountRefunded: input.paymentAmountRefunded ?? 0,
      stripeChargeId: `ch_${faker.string.alphanumeric(24)}`,
      disputeOpenedAt: input.paymentDisputeOpenedAt ?? null,
      disputeClosedAt: input.paymentDisputeClosedAt ?? null,
      disputeFundsWithdrawnAt: input.paymentDisputeFundsWithdrawnAt ?? null,
      disputeLostAt: input.paymentDisputeLostAt ?? null,
      createdAt: input.paymentCreatedAt ?? new Date(),
      organizationId: paymentOrganization.id
    });
    const referredUserId = paymentOrganization.createdByUserId ?? payerUserId;
    const referral = createReferral({
      referredUserId,
      affiliateId: affiliate.id,
      trialCreditsCents: input.referralTrialCreditsCents ?? null,
      createdAt: input.referredAt ?? new Date().toISOString()
    });
    const commission = generateDatabaseStripeTransaction({
      userId: input.isAffiliateAccountGone ? null : affiliate.userId,
      type: "affiliate_commission",
      status: input.commissionStatus ?? "succeeded",
      amount: input.commissionAmount ?? 500,
      amountRefunded: input.commissionAmountRefunded ?? 0,
      sourceTransactionId: payment.id,
      createdAt: input.commissionCreatedAt ?? new Date()
    });
    const bonus = generateDatabaseStripeTransaction({
      userId: affiliate.userId,
      type: "affiliate_commission",
      status: input.bonusStatus ?? "pending",
      amount: 500,
      amountRefunded: input.bonusAmountRefunded ?? 0,
      sourceTransactionId: payment.id,
      affiliateBonus: true,
      createdAt: input.commissionCreatedAt ?? new Date()
    });
    const affiliateWallet = createUserWallet({ userId: affiliate.userId, abuseLockedAt: input.affiliateAbuseLockedAt ?? null });
    const orphans = (input.orphanedCommissions ?? []).map(({ releaseCredit, ...overrides }) => {
      const orphanedCommission = generateDatabaseStripeTransaction({
        userId: affiliate.userId,
        type: "affiliate_commission",
        sourceTransactionId: null,
        sourceStripeChargeId: payment.stripeChargeId,
        ...overrides
      });

      return { orphanedCommission, releaseCredit: releaseCredit && createPaymentCredit({ transactionId: orphanedCommission.id, ...releaseCredit }) };
    });
    const orphanedCommissions = orphans.map(orphan => orphan.orphanedCommission);

    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    stripeTransactionRepository.find.mockResolvedValue(orphanedCommissions);
    stripeTransactionRepository.findAffiliateCommissionsOfDeletedPaymentAndLock.mockResolvedValue(orphanedCommissions);
    stripeTransactionRepository.findOneByAndLock.mockResolvedValue(payment);
    const findCommissionInLane = async (_sourceTransactionId: string, lane: AffiliateCommissionLane) => {
      if (lane.bonus) return input.hasBonus ? bonus : undefined;
      return input.hasCommission ? commission : undefined;
    };
    stripeTransactionRepository.findAffiliateCommissionBySourceAndLock.mockImplementation(findCommissionInLane);
    stripeTransactionRepository.createAffiliateCommission.mockImplementation(async created => ({
      ...(created.affiliateBonus ? bonus : commission),
      ...created
    }));
    stripeTransactionRepository.countAffiliateBonusesSince.mockResolvedValue(input.bonusesThisMonth ?? 0);
    stripeTransactionRepository.findById.mockResolvedValue(payment);

    const referralRepository = mock<ReferralRepository>();
    referralRepository.findWithAffiliateByReferredUserId.mockResolvedValue(input.isReferred === false ? undefined : { referral, affiliate });
    referralRepository.findByIdFresh.mockResolvedValue({ ...referral, firstCommissionAt: input.isFirstCommission ? null : new Date().toISOString() });
    referralRepository.markFirstCommission.mockResolvedValue(input.isFirstCommissionMarked ?? true);

    const affiliateRepository = mock<AffiliateRepository>();
    affiliateRepository.findOneBy.mockResolvedValue(input.isAffiliateGone ? undefined : affiliate);

    const paymentCreditRepository = mock<PaymentCreditRepository>();
    const paymentCredit =
      input.hasPaymentCredit === false ? undefined : createPaymentCredit({ transactionId: payment.id, status: input.paymentCreditStatus ?? "landed" });
    const releaseCredits = new Map([
      [commission.id, input.releaseCredit && createPaymentCredit({ transactionId: commission.id, ...input.releaseCredit })],
      [bonus.id, input.bonusReleaseCredit && createPaymentCredit({ transactionId: bonus.id, ...input.bonusReleaseCredit })],
      ...orphans.map(orphan => [orphan.orphanedCommission.id, orphan.releaseCredit] as const)
    ]);
    paymentCreditRepository.findByTransactionId.mockImplementation(async transactionId =>
      releaseCredits.has(transactionId) ? releaseCredits.get(transactionId) : paymentCredit
    );
    stripeTransactionRepository.findAffiliateCommissionBySource.mockImplementation(findCommissionInLane);

    const paymentCreditService = mock<PaymentCreditService>();
    paymentCreditService.hasLanded.mockImplementation(async transactionId => releaseCredits.get(transactionId)?.status === "landed");

    const paymentMethodRepository = mock<PaymentMethodRepository>();
    paymentMethodRepository.hasSharedFingerprint.mockResolvedValue(input.sharesPaymentMethod ?? false);

    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findById.mockResolvedValue(input.isOrganizationGone ? undefined : paymentOrganization);
    const affiliateUser = createUser({ id: affiliate.userId });
    const userRepository = mock<UserRepository>();
    userRepository.findById.mockResolvedValue(input.isAffiliateUserGone ? undefined : affiliateUser);
    const personalOrganizationService = mock<PersonalOrganizationService>();
    personalOrganizationService.ensureForUser.mockResolvedValue(affiliatePersonalOrganization);
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findOneByUserId.mockResolvedValue(input.affiliateHasWallet === false ? undefined : affiliateWallet);
    userWalletRepository.findOneByAndLock.mockResolvedValue(
      input.affiliateHasWallet === false
        ? undefined
        : { ...affiliateWallet, abuseLockedAt: input.affiliateAbuseLockedAtCredit ?? affiliateWallet.abuseLockedAt }
    );

    const refillService = mock<RefillService>();
    refillService.topUpWallet.mockResolvedValue({ walletId: affiliateWallet.id, address: "akash1affiliate" });
    refillService.reduceWalletBalance.mockResolvedValue({ shortfallCents: input.shortfallCents ?? 0 });

    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input.isProgramEnabled ?? true);

    const analyticsService = mock<AnalyticsService>();

    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async cb => await cb());

    const jobQueueService = mock<JobQueueService>();
    jobQueueService.enqueue.mockResolvedValue("job-id");

    const referredUsageService = mock<ReferredUsageService>();
    referredUsageService.hasConsumedAtLeast.mockImplementation(async (_referredUserId, _window, minCents) =>
      input.referredUserConsumedCents === undefined ? (input.hasConsumedBonusUsage ?? true) : input.referredUserConsumedCents >= minCents
    );
    referredUsageService.isIndexedThroughUtcDayOf.mockImplementation(async () => {
      if (input.isUsageIndexed === "error") throw new Error("chain index unavailable");
      return input.isUsageIndexed ?? true;
    });

    const billingConfig = mock<BillingConfig>({
      AFFILIATE_COMMISSION_HOLD_SECONDS: input.holdSeconds ?? HOLD_SECONDS,
      AFFILIATE_FIRST_PURCHASE_BONUS_AMOUNT: input.bonusAmountConfig ?? 500,
      AFFILIATE_FIRST_PURCHASE_BONUS_MIN_PAYMENT_AMOUNT: 2000,
      AFFILIATE_FIRST_PURCHASE_BONUS_MIN_USAGE_AMOUNT: 2000,
      AFFILIATE_FIRST_PURCHASE_BONUS_MONTHLY_CAP: input.bonusMonthlyCap ?? 10
    });

    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new AffiliateCommissionService(
      stripeTransactionRepository,
      referralRepository,
      affiliateRepository,
      paymentMethodRepository,
      paymentCreditRepository,
      paymentCreditService,
      organizationRepository,
      userRepository,
      personalOrganizationService,
      userWalletRepository,
      refillService,
      featureFlagsService,
      analyticsService,
      txService,
      jobQueueService,
      referredUsageService,
      billingConfig,
      createLogger
    );

    return {
      service,
      payment,
      affiliate,
      affiliatePersonalOrganization,
      affiliateUser,
      personalOrganizationService,
      referral,
      commission,
      bonus,
      orphanedCommissions,
      stripeTransactionRepository,
      referralRepository,
      affiliateRepository,
      paymentMethodRepository,
      paymentCreditRepository,
      paymentCreditService,
      organizationRepository,
      userWalletRepository,
      refillService,
      featureFlagsService,
      analyticsService,
      txService,
      jobQueueService,
      referredUsageService,
      logger
    };
  }
});
