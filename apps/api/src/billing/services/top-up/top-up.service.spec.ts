import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import createError from "http-errors";

import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { PaymentMethodService } from "@src/billing/services/payment-method/payment-method.service";
import type { PaymentRefusalService } from "@src/billing/services/payment-refusal/payment-refusal.service";
import type { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import type { TrialActivationJobService } from "@src/billing/services/trial-activation-job/trial-activation-job.service";
import type { TrialValidationService } from "@src/billing/services/trial-validation/trial-validation.service";
import type { UserRepository } from "@src/user/repositories";
import type { AccountStatusService } from "@src/user/services/account-status/account-status.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import type { SanctionedRegionScreeningService } from "@src/user/services/sanctioned-region-screening/sanctioned-region-screening.service";
import { TopUpService } from "./top-up.service";

import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { createTeamPayer, createUserPayer } from "@test/seeders/payer.seeder";

describe(TopUpService.name, () => {
  describe("topUp", () => {
    it("rejects a suspended user with account_suspended before asking for activation or charging", async () => {
      const { service, stripeTransactionService, trialActivationJobService } = setup({ userReason: "Chargeback" });
      const payer = createUserPayer({ user: { accountStatus: "suspended" } });

      await expect(service.topUp(payer, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended",
        data: { reason: "Chargeback" }
      });
      expect(trialActivationJobService.assertActivatedOrTrialRefused).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("refuses the top-up of an account its sanctioned-region screening suspends at checkout", async () => {
      const { service, stripeTransactionService, sanctionedRegionScreeningService } = setup();
      const payer = createUserPayer({ user: { accountStatus: "active" } });
      sanctionedRegionScreeningService.screen.mockImplementation(async user => ({ ...user, accountStatus: "suspended" }));

      await expect(service.topUp(payer, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toMatchObject({
        status: 403,
        errorCode: "account_suspended"
      });
      expect(sanctionedRegionScreeningService.screen).toHaveBeenCalledWith(payer.user, "checkout");
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("rejects a suspended member buying credits for a team while an active member is charged", async () => {
      const { service, stripeTransactionService, paymentMethodService } = setup();
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({ success: true, transactionId: faker.string.uuid(), transactionStatus: "pending" });
      const team = { id: faker.string.uuid() };

      await expect(
        service.topUp(createTeamPayer({ user: { accountStatus: "suspended" }, team }), { paymentMethodId: faker.string.uuid(), amount: 100 })
      ).rejects.toMatchObject({ status: 403, errorCode: "account_suspended" });
      await service.topUp(createTeamPayer({ user: { accountStatus: "active" }, team }), { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledTimes(1);
    });

    it("throws a retriable 409 without charging when the wallet is still provisioning", async () => {
      const { service, stripeTransactionService, trialActivationJobService, userWalletRepository, payingUser } = setup();
      userWalletRepository.findOneUsedBy.mockResolvedValue(mock<UserWalletOutput>({ activatedAt: null }));
      trialActivationJobService.assertActivatedOrTrialRefused.mockRejectedValue(createError(409, "provisioning", { errorCode: "wallet_provisioning" }));

      await expect(service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toMatchObject({
        status: 409,
        errorCode: "wallet_provisioning"
      });
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("returns transactionId and transactionStatus on successful payment", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();
      const transactionId = faker.string.uuid();

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId,
        transactionStatus: "pending"
      });

      const result = await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(result).toEqual({ success: true, transactionId, transactionStatus: "pending" });
    });

    it("resolves the transaction when awaitResolved is true", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();
      const transactionId = faker.string.uuid();
      const resolvedTransaction = generateDatabaseStripeTransaction({ id: transactionId, status: "succeeded" });

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId,
        transactionStatus: "pending"
      });
      stripeTransactionService.resolveTransaction.mockResolvedValue(resolvedTransaction);

      const result = await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100, awaitResolved: true });

      expect(stripeTransactionService.resolveTransaction).toHaveBeenCalledWith(transactionId);
      expect(result).toEqual({ success: true, transactionId, transactionStatus: "succeeded" });
    });

    it("checks the payer's recent refusals of the payment method before charging it", async () => {
      const { service, stripeTransactionService, paymentMethodService, paymentRefusalService, payingUser } = setup();
      const paymentMethodId = faker.string.uuid();
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId, amount: 100 });

      expect(paymentRefusalService.assertMayCharge).toHaveBeenCalledWith(payingUser.stripeCustomerId, paymentMethodId);
    });

    it("refuses without charging when the payment method was refused recently", async () => {
      const { service, stripeTransactionService, paymentMethodService, paymentRefusalService, payingUser } = setup();
      const refusal = createError(402, "refused", { errorCode: "payment_method_refused" });
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      paymentRefusalService.assertMayCharge.mockRejectedValue(refusal);

      await expect(service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toBe(refusal);
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("checks refusals before charging a new attempt key", async () => {
      const { service, stripeTransactionService, paymentMethodService, paymentRefusalService, payingUser } = setup();
      const paymentMethodId = faker.string.uuid();
      const attemptKey = faker.string.uuid();
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.hasRecordedPayment.mockResolvedValue(false);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId, amount: 100, idempotencyKey: attemptKey });

      expect(stripeTransactionService.hasRecordedPayment).toHaveBeenCalledWith(payingUser.user.id, `topup_${payingUser.user.id}_${attemptKey}`);
      expect(paymentRefusalService.assertMayCharge).toHaveBeenCalledWith(payingUser.stripeCustomerId, paymentMethodId);
    });

    it("returns the recorded payment of a replayed attempt key without checking refusals", async () => {
      const { service, stripeTransactionService, paymentMethodService, paymentRefusalService, payingUser } = setup();
      const attemptKey = faker.string.uuid();
      const transactionId = faker.string.uuid();
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.hasRecordedPayment.mockResolvedValue(true);
      paymentRefusalService.assertMayCharge.mockRejectedValue(createError(429, "paused", { errorCode: "payments_paused" }));
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId,
        transactionStatus: "succeeded"
      });

      const result = await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100, idempotencyKey: attemptKey });

      expect(paymentRefusalService.assertMayCharge).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `topup_${payingUser.user.id}_${attemptKey}` })
      );
      expect(result).toEqual({ success: true, transactionId, transactionStatus: "succeeded" });
    });

    it("validates the top-up amount against the wallet before contacting Stripe", async () => {
      const { service, stripeTransactionService, userWalletRepository, trialValidationService, paymentMethodService, payingUser } = setup();
      const wallet = mock<UserWalletOutput>({ isTrialing: true });
      userWalletRepository.findOneUsedBy.mockResolvedValue(wallet);
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(trialValidationService.validateTopUpAmount).toHaveBeenCalledWith(wallet, 100);
    });

    it("propagates the amount-validation rejection without ever calling Stripe", async () => {
      const { service, stripeTransactionService, userWalletRepository, trialValidationService, paymentMethodService, payingUser } = setup();
      userWalletRepository.findOneUsedBy.mockResolvedValue(mock<UserWalletOutput>({ isTrialing: true }));
      const trialError = Object.assign(new Error("First top-up must be at least $100 while on the free trial."), { status: 402 });
      trialValidationService.validateTopUpAmount.mockImplementation(() => {
        throw trialError;
      });

      await expect(service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 50 })).rejects.toBe(trialError);
      expect(paymentMethodService.hasPaymentMethod).not.toHaveBeenCalled();
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("forwards an undefined wallet to amount validation when no wallet exists", async () => {
      const { service, stripeTransactionService, userWalletRepository, trialValidationService, paymentMethodService, payingUser } = setup();
      userWalletRepository.findOneUsedBy.mockResolvedValue(undefined);
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 50 });

      expect(trialValidationService.validateTopUpAmount).toHaveBeenCalledWith(undefined, 50);
    });

    it("rejects when the payment method does not belong to the user", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();
      paymentMethodService.hasPaymentMethod.mockResolvedValue(false);

      await expect(service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toMatchObject({ status: 403 });
      expect(stripeTransactionService.createPaymentIntent).not.toHaveBeenCalled();
    });

    it("charges with the reject amount-mismatch policy", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ onAmountMismatch: "reject" }));
    });

    it("returns 3DS data when the charge requires action", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();
      const transactionId = faker.string.uuid();
      const paymentIntentId = faker.string.uuid();
      const clientSecret = faker.string.alphanumeric(32);

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: false,
        requiresAction: true,
        clientSecret,
        paymentIntentId,
        transactionId,
        transactionStatus: "requires_action"
      });

      const result = await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(result).toEqual({
        success: false,
        requiresAction: true,
        clientSecret,
        paymentIntentId,
        transactionId,
        transactionStatus: "requires_action"
      });
    });

    it("throws when the charge is neither successful nor a 3DS challenge", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: false,
        transactionId: faker.string.uuid()
      });

      await expect(service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 })).rejects.toThrow("Payment not successful");
    });

    it("namespaces the client attempt key with the user id before calling Stripe", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();
      const clientKey = faker.string.uuid();

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100, idempotencyKey: clientKey });

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `topup_${payingUser.user.id}_${clientKey}` })
      );
    });

    it("passes no idempotency key to Stripe when the client sends none", async () => {
      const { service, stripeTransactionService, paymentMethodService, payingUser } = setup();

      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payingUser, { paymentMethodId: faker.string.uuid(), amount: 100 });

      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: undefined }));
    });
  });

  describe("when a team organization pays", () => {
    it("charges the team's customer for the team, under its own idempotency key namespace", async () => {
      const { service, stripeTransactionService, paymentMethodService, trialActivationJobService, userWalletRepository } = setup();
      const payer = createTeamPayer();
      const clientKey = faker.string.uuid();
      userWalletRepository.findOneUsedBy.mockResolvedValue(mock<UserWalletOutput>({ userId: null, activatedAt: null, isTrialing: false }));
      paymentMethodService.hasPaymentMethod.mockResolvedValue(true);
      stripeTransactionService.createPaymentIntent.mockResolvedValue({
        success: true,
        paymentIntentId: faker.string.uuid(),
        transactionId: faker.string.uuid(),
        transactionStatus: "pending"
      });

      await service.topUp(payer, { paymentMethodId: "pm_1", amount: 100, idempotencyKey: clientKey });

      expect(userWalletRepository.findOneUsedBy).toHaveBeenCalledWith(payer.user.id);
      expect(trialActivationJobService.assertActivatedOrTrialRefused).not.toHaveBeenCalled();
      expect(paymentMethodService.hasPaymentMethod).toHaveBeenCalledWith("pm_1", payer);
      expect(stripeTransactionService.createPaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: payer.user.id,
          organizationId: payer.team!.id,
          customer: payer.stripeCustomerId,
          idempotencyKey: `org_topup_${payer.team!.id}_${payer.user.id}_${clientKey}`
        })
      );
    });
  });

  function setup(input: { userReason?: string } = {}) {
    const payingUser = createUserPayer();
    const userWalletRepository = mock<UserWalletRepository>();
    const trialActivationJobService = mock<TrialActivationJobService>();
    const trialValidationService = mock<TrialValidationService>();
    const paymentMethodService = mock<PaymentMethodService>();
    const stripeTransactionService = mock<StripeTransactionService>();
    const paymentRefusalService = mock<PaymentRefusalService>();
    const accountStatusService = mock<AccountStatusService>({ findUserReasonOf: vi.fn().mockResolvedValue(input.userReason ?? null) });
    const accountStatusGuard = new AccountStatusGuard(mock<UserRepository>(), accountStatusService);
    const sanctionedRegionScreeningService = mock<SanctionedRegionScreeningService>({ screen: vi.fn(async user => user) });
    const service = new TopUpService(
      userWalletRepository,
      trialActivationJobService,
      trialValidationService,
      paymentMethodService,
      stripeTransactionService,
      paymentRefusalService,
      accountStatusGuard,
      sanctionedRegionScreeningService
    );

    return {
      service,
      userWalletRepository,
      trialActivationJobService,
      trialValidationService,
      paymentMethodService,
      stripeTransactionService,
      paymentRefusalService,
      sanctionedRegionScreeningService,
      payingUser
    };
  }
});
