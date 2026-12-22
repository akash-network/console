import type { LoggerService } from "@akashnetwork/logging";
import { faker } from "@faker-js/faker";
import { DrizzleQueryError } from "drizzle-orm";
import createError from "http-errors";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { StripeTransactionRepository } from "@src/billing/repositories";
import { CancelAbandonedAuthentication } from "@src/billing/services/abandoned-authentication/cancel-abandoned-authentication.job";
import type { FirstPurchaseBonusService } from "@src/billing/services/first-purchase-bonus/first-purchase-bonus.service";
import type { PayerService } from "@src/billing/services/payer/payer.service";
import type { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import type { RefillService } from "@src/billing/services/refill/refill.service";
import { IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE, PAYMENT_IN_PROGRESS_ERROR_MESSAGE } from "@src/billing/services/stripe-error/stripe-error.service";
import { JOB_NAME } from "@src/core";
import type { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import type { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TimerService } from "@src/core/services/timer/timer.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import type { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { StripeTransactionService } from "./stripe-transaction.service";

import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { create as StripeSeederCreate } from "@test/seeders/stripe.seeder";
import { createTestPaymentIntent, TEST_CONSTANTS } from "@test/seeders/stripe-test-data.seeder";

describe(StripeTransactionService.name, () => {
  describe("createPaymentIntent", () => {
    const mockPaymentParams = {
      userId: TEST_CONSTANTS.USER_ID,
      customer: TEST_CONSTANTS.CUSTOMER_ID,
      payment_method: TEST_CONSTANTS.PAYMENT_METHOD_ID,
      amount: 100,
      confirm: true,
      onAmountMismatch: "reject" as const
    };

    it("creates the transaction and payment intent in USD regardless of caller input", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      const result = await service.createPaymentIntent(mockPaymentParams);
      expect(stripeTransactionRepository.create).toHaveBeenCalledWith({
        userId: mockPaymentParams.userId,
        type: "payment_intent",
        status: "created",
        amount: 10000,
        currency: "usd"
      });
      expect(stripe.paymentIntents.create).toHaveBeenCalledWith({
        customer: mockPaymentParams.customer,
        payment_method: mockPaymentParams.payment_method,
        amount: 10000,
        currency: "usd",
        confirm: mockPaymentParams.confirm,
        payment_method_types: ["card", "link"],
        metadata: {
          internal_transaction_id: "test-transaction-id"
        }
      });
      expect(result).toEqual({
        success: true,
        paymentIntentId: StripeSeederCreate().paymentIntent.id,
        transactionId: "test-transaction-id",
        transactionStatus: "created"
      });
    });

    it("marks an off-session charge so Stripe fails it instead of parking it on authentication", async () => {
      const { service, stripe } = setup();

      await service.createPaymentIntent({ ...mockPaymentParams, offSession: true });

      expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({ off_session: true, error_on_requires_action: true }));
    });

    it("leaves an on-session charge free to ask the present customer to authenticate", async () => {
      const { service, stripe } = setup();

      await service.createPaymentIntent(mockPaymentParams);

      expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.not.objectContaining({ off_session: expect.anything() }));
      expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.not.objectContaining({ error_on_requires_action: expect.anything() }));
    });

    it("does not consult the idempotency-key row lookup on keyless calls", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();

      await service.createPaymentIntent(mockPaymentParams);

      expect(stripeTransactionRepository.findOrCreateByIdempotencyKey).not.toHaveBeenCalled();
      expect(vi.mocked(stripe.paymentIntents.create).mock.calls[0]).toHaveLength(1);
    });

    describe("when an idempotency key is provided", () => {
      const idempotencyKey = `topup_${TEST_CONSTANTS.USER_ID}_11111111-2222-4333-8444-555555555555`;
      const keyedParams = { ...mockPaymentParams, idempotencyKey };

      it("finds or creates the row by key and forwards the key to Stripe", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripeIdempotencyKey: idempotencyKey });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });

        const result = await service.createPaymentIntent(keyedParams);

        expect(stripeTransactionRepository.findOrCreateByIdempotencyKey).toHaveBeenCalledWith({
          userId: keyedParams.userId,
          type: "payment_intent",
          status: "created",
          amount: 10000,
          currency: "usd",
          stripeIdempotencyKey: idempotencyKey
        });
        expect(stripeTransactionRepository.create).not.toHaveBeenCalled();
        expect(stripe.paymentIntents.create).toHaveBeenCalledWith(
          expect.objectContaining({
            amount: 10000,
            metadata: { internal_transaction_id: transaction.id }
          }),
          { idempotencyKey }
        );
        expect(result).toEqual(expect.objectContaining({ success: true, transactionId: transaction.id }));
      });

      it.each(["succeeded", "refunded"] as const)("short-circuits a replay of a %s row without contacting Stripe", async status => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status, stripePaymentIntentId: "pi_replayed" });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });

        const result = await service.createPaymentIntent(keyedParams);

        expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
        expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
        expect(result).toEqual({
          success: true,
          paymentIntentId: "pi_replayed",
          transactionId: transaction.id,
          transactionStatus: status
        });
      });

      it.each(["succeeded", "requires_capture"] as const)(
        "retrieves the live intent instead of creating one and defers the %s status to the webhook",
        async liveStatus => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "pending", stripePaymentIntentId: "pi_live" });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
          vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(createTestPaymentIntent({ id: "pi_live", status: liveStatus }));

          const result = await service.createPaymentIntent(keyedParams);

          expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_live");
          expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
          expect(stripeTransactionRepository.updateByIdUnlessSettled).not.toHaveBeenCalled();
          expect(result).toEqual({
            success: true,
            paymentIntentId: "pi_live",
            transactionId: transaction.id,
            transactionStatus: "pending"
          });
        }
      );

      it("records the mapped status when the live intent is processing", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "requires_action", stripePaymentIntentId: "pi_live" });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(createTestPaymentIntent({ id: "pi_live", status: "processing" }));

        const result = await service.createPaymentIntent(keyedParams);

        expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(transaction.id, { status: "pending" });
        expect(result).toEqual(expect.objectContaining({ success: true, transactionStatus: "pending" }));
      });

      it.each(["requires_action", "requires_confirmation"] as const)("resumes 3DS with the live client secret when the intent is in %s", async liveStatus => {
        const { service, stripe, stripeTransactionRepository, jobQueueService } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "requires_action", stripePaymentIntentId: "pi_live" });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(
          createTestPaymentIntent({ id: "pi_live", status: liveStatus, client_secret: "pi_live_secret" })
        );

        const result = await service.createPaymentIntent(keyedParams);

        expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
        expect(result).toEqual({
          success: false,
          paymentIntentId: "pi_live",
          requiresAction: true,
          clientSecret: "pi_live_secret",
          transactionId: transaction.id,
          transactionStatus: "requires_action"
        });
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(
          expect.objectContaining({ name: CancelAbandonedAuthentication[JOB_NAME], data: { transactionId: transaction.id } }),
          { singletonKey: `cancelAbandonedAuthentication.${transaction.id}`, startAfter: 3600 }
        );
      });

      it("defers the succeeded status to the webhook when a fresh keyed charge requires capture", async () => {
        const { service, stripeTransactionRepository } = setup({ paymentIntent: createTestPaymentIntent({ status: "requires_capture" }) });
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripeIdempotencyKey: idempotencyKey });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });

        const result = await service.createPaymentIntent(keyedParams);

        expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(transaction.id, {
          stripePaymentIntentId: createTestPaymentIntent().id
        });
        expect(result).toEqual(expect.objectContaining({ success: true, transactionStatus: "created" }));
      });

      it("synthesizes a 402 with the live decline reason when the intent requires a new payment method", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "pending", stripePaymentIntentId: "pi_live" });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
        vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(
          createTestPaymentIntent({
            id: "pi_live",
            status: "requires_payment_method",
            last_payment_error: { message: "Your card was declined." } as Stripe.PaymentIntent.LastPaymentError
          })
        );

        await expect(service.createPaymentIntent(keyedParams)).rejects.toMatchObject({
          status: 402,
          message: "Your card was declined.",
          errorCode: "card_declined"
        });
        expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(transaction.id, {
          status: "failed",
          errorMessage: "Your card was declined."
        });
      });

      it("rejects a reused key whose amount changed under the reject policy without touching the row or Stripe", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 5000, status: "created", stripePaymentIntentId: null });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });

        await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
        expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.updateByIdUnlessSettled).not.toHaveBeenCalled();
      });

      it.each(["succeeded", "refunded"] as const)(
        "rejects a reused key whose amount changed under the reject policy instead of replaying the %s row",
        async status => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 5000, status, stripePaymentIntentId: "pi_replayed" });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });

          await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
          expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
          expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
        }
      );

      it("rejects a reused key whose amount changed under the reject policy before resuming the recorded intent", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 5000, status: "pending", stripePaymentIntentId: "pi_live" });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });

        await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow(IDEMPOTENCY_KEY_MISMATCH_ERROR_MESSAGE);
        expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
        expect(stripeTransactionRepository.updateByIdUnlessSettled).not.toHaveBeenCalled();
      });

      it("charges the recorded amount when the tolerate policy sees a recomputed amount", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const reloadKey = "WalletBalanceReloadCheck.job_1";
        const transaction = generateDatabaseStripeTransaction({
          amount: 5000,
          status: "created",
          stripePaymentIntentId: null,
          stripeIdempotencyKey: reloadKey
        });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });

        const result = await service.createPaymentIntent({ ...mockPaymentParams, idempotencyKey: reloadKey, onAmountMismatch: "tolerate" });

        expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({ amount: 5000 }), { idempotencyKey: reloadKey });
        expect(result).toEqual(expect.objectContaining({ success: true, transactionId: transaction.id }));
      });

      it("maps a concurrent key-in-use rejection to the in-progress error without touching the row", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
        vi.mocked(stripe.paymentIntents.create).mockRejectedValue(
          new Stripe.errors.StripeInvalidRequestError({
            type: "invalid_request_error",
            code: "idempotency_key_in_use",
            message: "There is currently another in-progress request using this Idempotent Key"
          } as Stripe.StripeRawError)
        );

        await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow(PAYMENT_IN_PROGRESS_ERROR_MESSAGE);
        expect(stripeTransactionRepository.updateByIdUnlessSettled).not.toHaveBeenCalled();
      });

      it("rethrows a params-mismatch idempotency error without recording a failure", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
        const idempotencyError = new Stripe.errors.StripeIdempotencyError({
          type: "idempotency_error",
          message: "Keys for idempotent requests can only be used with the same parameters they were first used with."
        } as Stripe.StripeRawError);
        vi.mocked(stripe.paymentIntents.create).mockRejectedValue(idempotencyError);

        await expect(service.createPaymentIntent(keyedParams)).rejects.toBe(idempotencyError);
        expect(stripeTransactionRepository.updateByIdUnlessSettled).not.toHaveBeenCalled();
      });

      it("records failures through the settled-status guard", async () => {
        const { service, stripe, stripeTransactionRepository } = setup();
        const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
        stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
        vi.mocked(stripe.paymentIntents.create).mockRejectedValue(new Error("socket hang up"));

        await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow("socket hang up");
        expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(
          transaction.id,
          expect.objectContaining({ status: "failed", errorMessage: "Payment failed" })
        );
        expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
      });

      describe("when the charge fails", () => {
        it("records a card error's message, which Stripe writes for the customer", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          const cardError = new Stripe.errors.StripeCardError({
            type: "card_error",
            code: "card_declined",
            message: "Your card has insufficient funds.",
            payment_intent: createTestPaymentIntent({ id: "pi_declined", status: "requires_payment_method" })
          } as Stripe.StripeRawError);
          vi.mocked(stripe.paymentIntents.create).mockRejectedValue(cardError);

          await expect(service.createPaymentIntent(keyedParams)).rejects.toBe(cardError);
          expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(transaction.id, {
            status: "failed",
            errorMessage: "Your card has insufficient funds.",
            stripePaymentIntentId: "pi_declined"
          });
        });

        it("records the decline it raises when the new intent needs another payment method", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          vi.mocked(stripe.paymentIntents.create).mockResolvedValue(createTestPaymentIntent({ id: "pi_declined", status: "requires_payment_method" }));

          await expect(service.createPaymentIntent(keyedParams)).rejects.toMatchObject({ status: 402 });
          expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenLastCalledWith(
            transaction.id,
            expect.objectContaining({ status: "failed", errorMessage: "Payment method was declined. Please try a different card." })
          );
        });

        it("records a generic reason instead of a failed query's message and still rethrows the query error", async () => {
          const { service, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          const failedQuery = new DrizzleQueryError(
            'update "stripe_transactions" set "stripe_payment_intent_id" = $1',
            ["pi_created"],
            new Error("connection terminated")
          );
          stripeTransactionRepository.updateByIdUnlessSettled.mockRejectedValueOnce(failedQuery);

          await expect(service.createPaymentIntent(keyedParams)).rejects.toBe(failedQuery);
          expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenLastCalledWith(
            transaction.id,
            expect.objectContaining({ status: "failed", errorMessage: "Payment failed" })
          );
        });

        it.each([
          ["a network failure", new Error("socket hang up")],
          [
            "a request Stripe rejected",
            new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message: "No such customer: 'cus_123'" } as Stripe.StripeRawError)
          ],
          ["an http error the api does not expose", createError(503, "Signer unavailable")]
        ])("records a generic reason instead of the message of %s", async (_, error) => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripePaymentIntentId: null });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          vi.mocked(stripe.paymentIntents.create).mockRejectedValue(error);

          await expect(service.createPaymentIntent(keyedParams)).rejects.toBe(error);
          expect(stripeTransactionRepository.updateByIdUnlessSettled).toHaveBeenCalledWith(
            transaction.id,
            expect.objectContaining({ status: "failed", errorMessage: "Payment failed" })
          );
        });
      });

      describe("when a webhook settles the row mid-request", () => {
        it("responds with the settled outcome when the guard suppresses the fresh-charge update", async () => {
          const { service, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripeIdempotencyKey: idempotencyKey });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          stripeTransactionRepository.updateByIdUnlessSettled.mockResolvedValue(undefined);
          stripeTransactionRepository.findById.mockResolvedValue({ ...transaction, status: "succeeded", stripePaymentIntentId: "pi_settled" });

          const result = await service.createPaymentIntent(keyedParams);

          expect(result).toEqual({
            success: true,
            paymentIntentId: "pi_settled",
            transactionId: transaction.id,
            transactionStatus: "succeeded"
          });
        });

        it("responds with the settled outcome when the guard suppresses the resumed-intent update", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "pending", stripePaymentIntentId: "pi_live" });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
          vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(createTestPaymentIntent({ id: "pi_live", status: "processing" }));
          stripeTransactionRepository.updateByIdUnlessSettled.mockResolvedValue(undefined);
          stripeTransactionRepository.findById.mockResolvedValue({ ...transaction, status: "succeeded" });

          const result = await service.createPaymentIntent(keyedParams);

          expect(result).toEqual({
            success: true,
            paymentIntentId: "pi_live",
            transactionId: transaction.id,
            transactionStatus: "succeeded"
          });
        });

        it("responds with the settled outcome instead of throwing the stale decline", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "pending", stripePaymentIntentId: "pi_live" });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: false });
          vi.mocked(stripe.paymentIntents.retrieve).mockResolvedValue(createTestPaymentIntent({ id: "pi_live", status: "requires_payment_method" }));
          stripeTransactionRepository.updateByIdUnlessSettled.mockResolvedValue(undefined);
          stripeTransactionRepository.findById.mockResolvedValue({ ...transaction, status: "succeeded" });

          const result = await service.createPaymentIntent(keyedParams);

          expect(result).toEqual(expect.objectContaining({ success: true, transactionStatus: "succeeded" }));
        });

        it("responds with the settled outcome instead of rethrowing a stale charge error", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripeIdempotencyKey: idempotencyKey });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          vi.mocked(stripe.paymentIntents.create).mockRejectedValue(new Error("socket hang up"));
          stripeTransactionRepository.updateByIdUnlessSettled.mockResolvedValue(undefined);
          stripeTransactionRepository.findById.mockResolvedValue({ ...transaction, status: "succeeded", stripePaymentIntentId: "pi_settled" });

          const result = await service.createPaymentIntent(keyedParams);

          expect(result).toEqual(expect.objectContaining({ success: true, paymentIntentId: "pi_settled", transactionStatus: "succeeded" }));
        });

        it("rethrows the original error when the suppressed row is not actually settled", async () => {
          const { service, stripe, stripeTransactionRepository } = setup();
          const transaction = generateDatabaseStripeTransaction({ amount: 10000, status: "created", stripeIdempotencyKey: idempotencyKey });
          stripeTransactionRepository.findOrCreateByIdempotencyKey.mockResolvedValue({ transaction, isNew: true });
          vi.mocked(stripe.paymentIntents.create).mockRejectedValue(new Error("socket hang up"));
          stripeTransactionRepository.updateByIdUnlessSettled.mockResolvedValue(undefined);
          stripeTransactionRepository.findById.mockResolvedValue({ ...transaction, status: "failed" });

          await expect(service.createPaymentIntent(keyedParams)).rejects.toThrow("socket hang up");
        });
      });
    });
  });

  describe("hasRecordedPayment", () => {
    const idempotencyKey = `topup_${TEST_CONSTANTS.USER_ID}_11111111-2222-4333-8444-555555555555`;

    it("looks the attempt up by its key and user", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneBy.mockResolvedValue(undefined);

      await service.hasRecordedPayment(TEST_CONSTANTS.USER_ID, idempotencyKey);

      expect(stripeTransactionRepository.findOneBy).toHaveBeenCalledWith({ stripeIdempotencyKey: idempotencyKey, userId: TEST_CONSTANTS.USER_ID });
    });

    it("returns false for an attempt key that was never used", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneBy.mockResolvedValue(undefined);

      expect(await service.hasRecordedPayment(TEST_CONSTANTS.USER_ID, idempotencyKey)).toBe(false);
    });

    it("returns true when the attempt already reached Stripe", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneBy.mockResolvedValue(
        generateDatabaseStripeTransaction({ status: "pending", stripePaymentIntentId: "pi_recorded", stripeIdempotencyKey: idempotencyKey })
      );

      expect(await service.hasRecordedPayment(TEST_CONSTANTS.USER_ID, idempotencyKey)).toBe(true);
    });

    it("returns true when the attempt already settled", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneBy.mockResolvedValue(
        generateDatabaseStripeTransaction({ status: "succeeded", stripePaymentIntentId: null, stripeIdempotencyKey: idempotencyKey })
      );

      expect(await service.hasRecordedPayment(TEST_CONSTANTS.USER_ID, idempotencyKey)).toBe(true);
    });

    it("returns false when the attempt was recorded but never reached Stripe", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findOneBy.mockResolvedValue(
        generateDatabaseStripeTransaction({ status: "created", stripePaymentIntentId: null, stripeIdempotencyKey: idempotencyKey })
      );

      expect(await service.hasRecordedPayment(TEST_CONSTANTS.USER_ID, idempotencyKey)).toBe(false);
    });
  });

  describe("when a top-up asks the customer to authenticate", () => {
    const params = {
      userId: TEST_CONSTANTS.USER_ID,
      customer: TEST_CONSTANTS.CUSTOMER_ID,
      payment_method: TEST_CONSTANTS.PAYMENT_METHOD_ID,
      amount: 100,
      confirm: true,
      onAmountMismatch: "reject" as const
    };

    it("schedules the abandoned authentication to be canceled an hour later", async () => {
      const { service, jobQueueService } = setup({ paymentIntent: createTestPaymentIntent({ status: "requires_action" }) });

      const result = await service.createPaymentIntent(params);

      expect(result).toMatchObject({ requiresAction: true, transactionId: "test-transaction-id" });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ name: CancelAbandonedAuthentication[JOB_NAME], data: { transactionId: "test-transaction-id" } }),
        { singletonKey: "cancelAbandonedAuthentication.test-transaction-id", startAfter: 3600 }
      );
    });

    it("still hands the challenge to the customer when the cleanup cannot be scheduled", async () => {
      const { service, jobQueueService, logger } = setup({ paymentIntent: createTestPaymentIntent({ status: "requires_action" }) });
      const error = new Error("queue unavailable");
      jobQueueService.enqueue.mockRejectedValue(error);

      const result = await service.createPaymentIntent(params);

      expect(result).toMatchObject({ success: false, requiresAction: true, clientSecret: "pi_test_123_secret" });
      expect(logger.error).toHaveBeenCalledWith({ event: "ABANDONED_AUTHENTICATION_CANCEL_NOT_SCHEDULED", transactionId: "test-transaction-id", error });
    });

    it("schedules nothing for a charge that needs no authentication", async () => {
      const { service, jobQueueService } = setup();

      await service.createPaymentIntent(params);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });
  });

  describe("cancelAbandonedAuthentication", () => {
    it.each(["requires_action", "requires_confirmation", "requires_payment_method"] as const)(
      "cancels an intent left in %s and records the row as canceled",
      async liveStatus => {
        const { service, stripe, stripeTransactionRepository, logger } = setup({
          paymentIntent: createTestPaymentIntent({ id: "pi_stalled", status: liveStatus })
        });
        stripeTransactionRepository.findById.mockResolvedValue(
          generateDatabaseStripeTransaction({ id: "tx_stalled", status: "requires_action", stripePaymentIntentId: "pi_stalled" })
        );

        await service.cancelAbandonedAuthentication("tx_stalled");

        expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_stalled");
        expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_stalled", { cancellation_reason: "abandoned" });
        expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_stalled", { status: "canceled" });
        expect(logger.info).toHaveBeenCalledWith({ event: "ABANDONED_AUTHENTICATION_CANCELED", transactionId: "tx_stalled", paymentIntentId: "pi_stalled" });
      }
    );

    it("records the row as canceled without canceling again when the intent is already canceled at Stripe", async () => {
      const { service, stripe, stripeTransactionRepository, logger } = setup({
        paymentIntent: createTestPaymentIntent({ id: "pi_canceled", status: "canceled" })
      });
      stripeTransactionRepository.findById.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx_canceled", status: "requires_action", stripePaymentIntentId: "pi_canceled" })
      );

      await service.cancelAbandonedAuthentication("tx_canceled");

      expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_canceled", { status: "canceled" });
      expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "ABANDONED_AUTHENTICATION_CANCELED" }));
    });

    it.each(["succeeded", "processing"] as const)("leaves an intent that is already %s alone", async liveStatus => {
      const { service, stripe, stripeTransactionRepository } = setup({ paymentIntent: createTestPaymentIntent({ id: "pi_done", status: liveStatus }) });
      stripeTransactionRepository.findById.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx_done", status: "requires_action", stripePaymentIntentId: "pi_done" })
      );

      await service.cancelAbandonedAuthentication("tx_done");

      expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_done");
      expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).not.toHaveBeenCalled();
    });

    it.each(["succeeded", "failed", "refunded", "canceled"] as const)("does not ask Stripe about a row that is already %s", async status => {
      const { service, stripe, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx_closed", status, stripePaymentIntentId: "pi_closed" })
      );

      await service.cancelAbandonedAuthentication("tx_closed");

      expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
      expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    });

    it("does nothing for a row that never recorded an intent", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx_bare", status: "created", stripePaymentIntentId: null })
      );

      await service.cancelAbandonedAuthentication("tx_bare");

      expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    });

    it("does nothing for a row that is gone", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(undefined);

      await service.cancelAbandonedAuthentication("tx_gone");

      expect(stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    });

    it("lets a refused cancel fail the job so it is retried", async () => {
      const { service, stripe, stripeTransactionRepository } = setup({
        paymentIntent: createTestPaymentIntent({ id: "pi_stalled", status: "requires_action" })
      });
      stripeTransactionRepository.findById.mockResolvedValue(
        generateDatabaseStripeTransaction({ id: "tx_stalled", status: "requires_action", stripePaymentIntentId: "pi_stalled" })
      );
      const error = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Service unavailable" });
      vi.mocked(stripe.paymentIntents.cancel).mockRejectedValue(error);

      await expect(service.cancelAbandonedAuthentication("tx_stalled")).rejects.toBe(error);
      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).not.toHaveBeenCalled();
    });
  });

  describe("cancelUnauthenticatedPaymentIntent", () => {
    it("cancels the intent at Stripe and records the row as canceled", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();

      await service.cancelUnauthenticatedPaymentIntent("pi_stalled");

      expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_stalled", { cancellation_reason: "abandoned" });
      expect(stripeTransactionRepository.updateByPaymentIntentIdUnlessSettled).toHaveBeenCalledWith("pi_stalled", { status: "canceled" });
    });

    it("logs a refused cancel instead of throwing, so the decline it accompanies is still recorded", async () => {
      const { service, stripe, logger } = setup();
      const error = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Service unavailable" });
      vi.mocked(stripe.paymentIntents.cancel).mockRejectedValue(error);

      await expect(service.cancelUnauthenticatedPaymentIntent("pi_stalled")).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "PAYMENT_INTENT_CANCEL_FAILED", paymentIntentId: "pi_stalled", error }));
    });
  });

  describe("resolveTransaction", () => {
    it("returns transaction once it reaches terminal status", async () => {
      const { service, stripeTransactionRepository } = setup();
      const terminalTransaction = generateDatabaseStripeTransaction({ id: "tx_1", status: "succeeded" });

      stripeTransactionRepository.findById.mockResolvedValue(terminalTransaction);

      const result = await service.resolveTransaction("tx_1");

      expect(result).toEqual(terminalTransaction);
      expect(stripeTransactionRepository.findById).toHaveBeenCalledWith("tx_1");
    }, 10_000);

    it("keeps polling until transaction reaches terminal status", async () => {
      const { service, stripeTransactionRepository } = setup();
      const pendingTransaction = generateDatabaseStripeTransaction({ id: "tx_1", status: "pending" });
      const succeededTransaction = generateDatabaseStripeTransaction({ id: "tx_1", status: "succeeded" });

      stripeTransactionRepository.findById
        .mockResolvedValueOnce(pendingTransaction)
        .mockResolvedValueOnce(pendingTransaction)
        .mockResolvedValueOnce(succeededTransaction);

      const result = await service.resolveTransaction("tx_1");

      expect(result).toEqual(succeededTransaction);
      expect(stripeTransactionRepository.findById).toHaveBeenCalledTimes(3);
    }, 10_000);

    it("throws 404 when transaction is not found", async () => {
      const { service, stripeTransactionRepository } = setup();

      stripeTransactionRepository.findById.mockResolvedValue(undefined);

      await expect(service.resolveTransaction("tx_nonexistent")).rejects.toMatchObject({ status: 404 });
    }, 10_000);

    it("resolves with failed status as terminal", async () => {
      const { service, stripeTransactionRepository } = setup();
      const failedTransaction = generateDatabaseStripeTransaction({ id: "tx_1", status: "failed" });

      stripeTransactionRepository.findById.mockResolvedValue(failedTransaction);

      const result = await service.resolveTransaction("tx_1");

      expect(result).toEqual(failedTransaction);
    }, 10_000);
  });

  describe("settlePaymentIntent", () => {
    it("throws when the transaction a payment intent names is missing", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(undefined);
      const transactionId = faker.string.uuid();

      await expect(service.settlePaymentIntent(createSucceededEvent({ internal_transaction_id: transactionId }))).rejects.toMatchObject({ status: 500 });

      expect(stripeTransactionRepository.findById).toHaveBeenCalledWith(transactionId);
    });

    it("acknowledges and logs a payment Console did not create without looking up its customer", async () => {
      const { service, stripeTransactionRepository, payerService, logger } = setup();
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(undefined);
      const event = createSucceededEvent({ user_id: faker.string.uuid() });

      const outcome = await service.settlePaymentIntent(event);

      expect(outcome).toEqual({});
      expect(stripeTransactionRepository.findByPaymentIntentId).toHaveBeenCalledWith(event.data.object.id);
      expect(payerService.findByStripeCustomerId).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "PAYMENT_INTENT_OF_ANOTHER_PRODUCT_IGNORED", paymentIntentId: event.data.object.id });
    });

    it("settles a payment that names no transaction but is recorded on one", async () => {
      const { service, stripeTransactionRepository, payerService } = setup();
      stripeTransactionRepository.findByPaymentIntentId.mockResolvedValue(generateDatabaseStripeTransaction({ status: "created" }));
      const event = createSucceededEvent({});

      await service.settlePaymentIntent(event);

      expect(payerService.findByStripeCustomerId).toHaveBeenCalledWith(event.data.object.customer);
    });

    function createSucceededEvent(metadata: Stripe.Metadata) {
      return {
        id: `evt_${faker.string.alphanumeric(24)}`,
        type: "payment_intent.succeeded",
        data: { object: createTestPaymentIntent({ metadata }) as Stripe.PaymentIntent }
      } as Stripe.PaymentIntentSucceededEvent;
    }
  });

  describe("recordCouponClaim", () => {
    it("creates a pending coupon_claim transaction with the coupon metadata", async () => {
      const { service, stripeTransactionRepository } = setup();

      const result = await service.recordCouponClaim({
        userId: "user_1",
        amount: 1000,
        currency: "usd",
        couponId: "coupon_1",
        promotionCodeId: "promo_1",
        invoiceId: "in_1",
        description: "Coupon: Test"
      });

      expect(stripeTransactionRepository.create).toHaveBeenCalledWith({
        userId: "user_1",
        type: "coupon_claim",
        status: "pending",
        amount: 1000,
        currency: "usd",
        stripeCouponId: "coupon_1",
        stripePromotionCodeId: "promo_1",
        stripeInvoiceId: "in_1",
        description: "Coupon: Test"
      });
      expect(result).toEqual(expect.objectContaining({ type: "coupon_claim" }));
    });
  });

  function setup(params: { paymentIntent?: Stripe.Response<Stripe.PaymentIntent> } = {}) {
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    const timerService = mock<TimerService>();
    const payerService = mock<PayerService>();
    payerService.findByStripeCustomerId.mockResolvedValue(undefined);
    const logger = mock<LoggerService>();

    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });

    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async callback => await callback());
    const jobQueueService = mock<JobQueueService>();
    const service = new StripeTransactionService(
      stripe,
      stripeTransactionRepository,
      mock<RefillService>(),
      mock<FirstPurchaseBonusService>(),
      timerService,
      payerService,
      mock<DomainEventsService>(),
      jobQueueService,
      mock<AnalyticsService>(),
      mock<OrganizationRepository>(),
      mock<PaymentCreditService>(),
      txService,
      () => logger
    );

    stripeTransactionRepository.create.mockImplementation(async input => ({
      id: "test-transaction-id",
      userId: input.userId ?? null,
      organizationId: input.organizationId ?? "organization-1",
      type: input.type,
      status: input.status ?? "created",
      amount: input.amount,
      amountRefunded: input.amountRefunded ?? 0,
      bonusAmount: input.bonusAmount ?? 0,
      currency: input.currency ?? "usd",
      stripePaymentIntentId: input.stripePaymentIntentId ?? null,
      stripeChargeId: input.stripeChargeId ?? null,
      stripeCouponId: input.stripeCouponId ?? null,
      stripePromotionCodeId: input.stripePromotionCodeId ?? null,
      stripeInvoiceId: input.stripeInvoiceId ?? null,
      stripeIdempotencyKey: input.stripeIdempotencyKey ?? null,
      paymentMethodType: input.paymentMethodType ?? null,
      cardBrand: input.cardBrand ?? null,
      cardLast4: input.cardLast4 ?? null,
      receiptUrl: input.receiptUrl ?? null,
      description: input.description ?? null,
      errorMessage: input.errorMessage ?? null,
      sourceTransactionId: input.sourceTransactionId ?? null,
      sourceStripeChargeId: input.sourceStripeChargeId ?? null,
      affiliateBonus: input.affiliateBonus ?? false,
      disputeOpenedAt: input.disputeOpenedAt ?? null,
      disputeClosedAt: input.disputeClosedAt ?? null,
      disputeFundsWithdrawnAt: input.disputeFundsWithdrawnAt ?? null,
      disputeLostAt: input.disputeLostAt ?? null,
      createdAt: new Date(),
      updatedAt: new Date()
    }));
    stripeTransactionRepository.updateById.mockResolvedValue(undefined);

    const stripeData = StripeSeederCreate();
    const paymentIntentToReturn = params.paymentIntent || stripeData.paymentIntent;
    vi.spyOn(stripe.paymentIntents, "create").mockResolvedValue(paymentIntentToReturn);
    vi.spyOn(stripe.paymentIntents, "retrieve").mockResolvedValue(paymentIntentToReturn);
    vi.spyOn(stripe.paymentIntents, "cancel").mockResolvedValue(paymentIntentToReturn);

    return {
      service,
      stripe,
      stripeTransactionRepository,
      timerService,
      payerService,
      jobQueueService,
      logger
    };
  }
});
