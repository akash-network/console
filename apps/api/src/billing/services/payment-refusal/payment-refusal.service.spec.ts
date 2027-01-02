import { faker } from "@faker-js/faker";
import Stripe from "stripe";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { AUTO_RECHARGE_METADATA_KEY } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import {
  MAX_REFUSALS_PER_WINDOW,
  PAYMENT_METHOD_REFUSED_ERROR_CODE,
  PaymentRefusalService,
  PAYMENTS_PAUSED_ERROR_CODE,
  REFUSAL_WINDOW_MS,
  REFUSALS_PER_PAYMENT_METHOD
} from "./payment-refusal.service";

import { createTestPaymentIntent } from "@test/seeders/stripe-test-data.seeder";

describe(PaymentRefusalService.name, () => {
  describe("findRecentRefusals", () => {
    it("lists the customer's payments made within the refusal window", async () => {
      const now = new Date("2026-11-08T12:00:00.500Z");
      const { service, stripe, customerId } = setup({ paymentIntents: [], now });

      await service.findRecentRefusals(customerId);

      expect(stripe.paymentIntents.list).toHaveBeenCalledWith({
        customer: customerId,
        created: { gt: Math.floor((now.getTime() - REFUSAL_WINDOW_MS) / 1000) },
        limit: 100
      });
    });

    it("returns no refusals when no recent payment was refused", async () => {
      const { service, customerId } = setup({ paymentIntents: [succeeded({ secondsAgo: 60 })] });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("reports a payment method once it has been refused repeatedly", async () => {
      const refusedMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const otherMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: [
          ...Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) => refused({ paymentMethodId: refusedMethodId, secondsAgo: 60 + index })),
          ...Array.from({ length: REFUSALS_PER_PAYMENT_METHOD - 1 }, (_, index) => refused({ paymentMethodId: otherMethodId, secondsAgo: 120 + index }))
        ]
      });

      const { refusedPaymentMethodIds } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([refusedMethodId]);
    });

    it("reads the refused payment method off the intent when the payment error does not name it", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) =>
          createConsolePaymentIntent({
            status: "requires_payment_method",
            created: secondsAgo(60 + index),
            payment_method: paymentMethodId,
            last_payment_error: { type: "card_error", code: "card_declined" }
          })
        )
      });

      const { refusedPaymentMethodIds } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([paymentMethodId]);
    });

    it("ignores payment errors the payment method did not cause", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          createConsolePaymentIntent({
            status: "requires_payment_method",
            created: secondsAgo(60 + index),
            payment_method: paymentMethodId,
            last_payment_error: { type: "api_error", code: "processing_error" }
          })
        )
      });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("counts a failed 3D Secure check as a refusal of the payment method", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) =>
          createConsolePaymentIntent({
            status: "requires_payment_method",
            created: secondsAgo(60 + index),
            payment_method: paymentMethodId,
            last_payment_error: { type: "invalid_request_error", code: "payment_intent_authentication_failure" }
          })
        )
      });

      const { refusedPaymentMethodIds } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([paymentMethodId]);
    });

    it("ignores refusals of automatic recharges", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          refused({ paymentMethodId, secondsAgo: 60 + index, metadata: { ...createConsoleMetadata(), [AUTO_RECHARGE_METADATA_KEY]: "true" } })
        )
      });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("ignores refusals of payments Console did not create", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refused({ paymentMethodId, secondsAgo: 60 + index, metadata: {} }))
      });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("keeps refusals when the later payment that succeeded was not created by Console", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: [
          succeeded({ secondsAgo: 30, metadata: {} }),
          ...Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) => refused({ paymentMethodId, secondsAgo: 60 + index }))
        ]
      });

      const { refusedPaymentMethodIds } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([paymentMethodId]);
    });

    it("forgets refusals once a later payment succeeds", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: [
          succeeded({ secondsAgo: 30 }),
          ...Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refused({ paymentMethodId, secondsAgo: 60 + index }))
        ]
      });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("keeps refusals that came after the last successful payment", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: [
          ...Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) => refused({ paymentMethodId, secondsAgo: 60 + index })),
          succeeded({ secondsAgo: 600 })
        ]
      });

      const { refusedPaymentMethodIds } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([paymentMethodId]);
    });

    it("ignores payments that are still awaiting the customer without a refusal", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          createConsolePaymentIntent({ status: "requires_action", created: secondsAgo(60 + index), payment_method: paymentMethodId })
        )
      });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("pauses payments until the earliest of the latest refusals leaves the window", async () => {
      const refusalAges = Array.from({ length: MAX_REFUSALS_PER_WINDOW + 1 }, (_, index) => 60 * (index + 1));
      const paymentIntents = refusalAges.map(age => refused({ paymentMethodId: `pm_${faker.string.alphanumeric(10)}`, secondsAgo: age }));
      const { service, customerId } = setup({ paymentIntents });
      const earliestCountedRefusalAt = paymentIntents[MAX_REFUSALS_PER_WINDOW - 1].created * 1000;

      const { pausedUntil } = await service.findRecentRefusals(customerId);

      expect(pausedUntil).toEqual(new Date(earliestCountedRefusalAt + REFUSAL_WINDOW_MS));
    });

    it("does not pause payments before enough refusals add up", async () => {
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW - 1 }, (_, index) =>
          refused({ paymentMethodId: `pm_${faker.string.alphanumeric(10)}`, secondsAgo: 60 + index })
        )
      });

      const { pausedUntil } = await service.findRecentRefusals(customerId);

      expect(pausedUntil).toBeNull();
    });

    it("counts a refusal without a known payment method towards the pause", async () => {
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          createConsolePaymentIntent({
            status: "requires_payment_method",
            created: secondsAgo(60 + index),
            payment_method: null,
            last_payment_error: { type: "card_error", code: "card_declined" }
          })
        )
      });

      const { refusedPaymentMethodIds, pausedUntil } = await service.findRecentRefusals(customerId);

      expect(refusedPaymentMethodIds).toEqual([]);
      expect(pausedUntil).not.toBeNull();
    });

    it("lists the customer's setup intents with their latest attempt", async () => {
      const { service, stripe, customerId, autoPagingToArray } = setup({ paymentIntents: [] });

      await service.findRecentRefusals(customerId);

      expect(stripe.setupIntents.list).toHaveBeenCalledWith({ customer: customerId, limit: 100, expand: ["data.latest_attempt"] });
      expect(autoPagingToArray).toHaveBeenCalledWith({ limit: 1000 });
    });

    it("reads the attempts made within the refusal window on a setup intent", async () => {
      const now = new Date("2026-11-08T12:00:00.500Z");
      const intent = setupIntent({ attempts: [refusedAttempt({ createdAt: now.getTime() / 1000 - 60 })] });
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: [intent], now });

      await service.findRecentRefusals(customerId);

      expect(stripe.setupAttempts.list).toHaveBeenCalledWith({
        setup_intent: intent.id,
        created: { gt: Math.floor((now.getTime() - REFUSAL_WINDOW_MS) / 1000) },
        limit: 100
      });
    });

    it("pauses payments once enough new payment methods are refused, until the oldest counted refusal leaves the window", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const { service, customerId } = setup({ paymentIntents: [], setupIntents: [setupIntent({ attempts })] });

      const refusals = await service.findRecentRefusals(customerId);

      expect(refusals).toEqual({
        refusedPaymentMethodIds: [],
        pausedUntil: new Date(attempts[MAX_REFUSALS_PER_WINDOW - 1].created * 1000 + REFUSAL_WINDOW_MS)
      });
    });

    it("counts refused new payment methods together with refused charges", async () => {
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: 2 }, (_, index) => refused({ paymentMethodId: `pm_${faker.string.alphanumeric(10)}`, secondsAgo: 60 + index })),
        setupIntents: [
          setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(30) }), refusedAttempt({ createdAt: secondsAgo(40) })] }),
          setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(50) })] })
        ]
      });

      const { pausedUntil } = await service.findRecentRefusals(customerId);

      expect(pausedUntil).not.toBeNull();
    });

    it("counts a new payment method that failed its 3D Secure check", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
        setupAttempt({
          createdAt: secondsAgo(60 + index),
          setupError: { type: "invalid_request_error", code: "setup_intent_authentication_failure" }
        })
      );
      const { service, customerId } = setup({ paymentIntents: [], setupIntents: [setupIntent({ attempts })] });

      const { pausedUntil } = await service.findRecentRefusals(customerId);

      expect(pausedUntil).not.toBeNull();
    });

    it("does not count setup attempts the payment method did not fail", async () => {
      const attempts = [
        ...Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          setupAttempt({ createdAt: secondsAgo(60 + index), setupError: { type: "invalid_request_error", code: "setup_intent_unexpected_state" } })
        ),
        ...Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => setupAttempt({ createdAt: secondsAgo(120 + index), setupError: null }))
      ];
      const { service, customerId } = setup({ paymentIntents: [], setupIntents: [setupIntent({ attempts })] });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("counts only the new payment methods refused since the last successful payment", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(120 + index) }));
      const { service, customerId } = setup({ paymentIntents: [succeeded({ secondsAgo: 60 })], setupIntents: [setupIntent({ attempts })] });

      expect(await service.findRecentRefusals(customerId)).toEqual({ refusedPaymentMethodIds: [], pausedUntil: null });
    });

    it("skips setup intents that were not attempted within the window", async () => {
      const { service, stripe, customerId } = setup({
        paymentIntents: [],
        setupIntents: [setupIntent({ attempts: [] }), setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(REFUSAL_WINDOW_MS / 1000 + 60) })] })]
      });

      await service.findRecentRefusals(customerId);

      expect(stripe.setupAttempts.list).not.toHaveBeenCalled();
    });

    it("reads a refused setup intent ahead of more recent successful ones", async () => {
      const refusedIntent = setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(600) })] });
      const succeededIntents = Array.from({ length: 20 }, (_, index) =>
        setupIntent({ status: "succeeded", attempts: [setupAttempt({ createdAt: secondsAgo(60 + index), setupError: null })] })
      );
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: [...succeededIntents, refusedIntent] });

      await service.findRecentRefusals(customerId);

      expect(stripe.setupAttempts.list).toHaveBeenCalledTimes(20);
      expect(stripe.setupAttempts.list).toHaveBeenCalledWith(expect.objectContaining({ setup_intent: refusedIntent.id }));
    });

    it("reads the attempts of only the most recently attempted setup intents", async () => {
      const oldest = setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(600) })] });
      const newer = Array.from({ length: 20 }, (_, index) => setupIntent({ attempts: [refusedAttempt({ createdAt: secondsAgo(60 + index) })] }));
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: [oldest, ...newer] });

      await service.findRecentRefusals(customerId);

      expect(vi.mocked(stripe.setupAttempts.list).mock.calls.map(([params]) => params?.setup_intent)).toEqual(newer.map(intent => intent.id));
    });
  });

  describe("assertMayAddPaymentMethod", () => {
    it("allows a new payment method when payments are not paused", async () => {
      const { service, customerId } = setup({ paymentIntents: [] });

      await expect(service.assertMayAddPaymentMethod(customerId)).resolves.toBeUndefined();
    });

    it("refuses a new payment method while payments are paused and says when to retry", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const { service, customerId } = setup({ paymentIntents: [], setupIntents: [setupIntent({ attempts })] });

      const error = await service.assertMayAddPaymentMethod(customerId).catch(caught => caught);

      expect(error).toMatchObject({ status: 429, errorCode: PAYMENTS_PAUSED_ERROR_CODE, errorType: "payment_error" });
      expect(Number(error.headers["Retry-After"])).toBeGreaterThan(0);
    });
  });

  describe("cancelOpenSetupsWhilePaused", () => {
    it("leaves open setup intents alone while payments are not paused", async () => {
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: [setupIntent({ attempts: [] })] });

      await service.cancelOpenSetupsWhilePaused(customerId);

      expect(stripe.setupIntents.cancel).not.toHaveBeenCalled();
    });

    it("cancels the setup intents that could still be confirmed once payments are paused", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const refusedIntent = setupIntent({ attempts });
      const untouchedIntent = setupIntent({ attempts: [] });
      const succeededIntent = setupIntent({ attempts: [], status: "succeeded" });
      const canceledIntent = setupIntent({ attempts: [], status: "canceled" });
      const { service, stripe, customerId } = setup({
        paymentIntents: [],
        setupIntents: [refusedIntent, untouchedIntent, succeededIntent, canceledIntent]
      });

      await service.cancelOpenSetupsWhilePaused(customerId);

      expect(vi.mocked(stripe.setupIntents.cancel).mock.calls).toEqual([[refusedIntent.id], [untouchedIntent.id]]);
    });

    it.each(["requires_confirmation", "requires_action"] as const)("also cancels a setup intent left in %s", async status => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const pendingIntent = setupIntent({ attempts, status });
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: [pendingIntent] });

      await service.cancelOpenSetupsWhilePaused(customerId);

      expect(stripe.setupIntents.cancel).toHaveBeenCalledWith(pendingIntent.id);
    });

    it("cancels several setup intents at a time without sending them to Stripe all at once", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const openIntents = [setupIntent({ attempts }), ...Array.from({ length: 24 }, () => setupIntent({ attempts: [] }))];
      const { service, stripe, customerId } = setup({ paymentIntents: [], setupIntents: openIntents });
      let inFlight = 0;
      let peakInFlight = 0;
      vi.mocked(stripe.setupIntents.cancel).mockImplementation(async () => {
        peakInFlight = Math.max(peakInFlight, ++inFlight);
        await new Promise(resolve => setImmediate(resolve));
        inFlight--;
        return mock<Stripe.Response<Stripe.SetupIntent>>();
      });

      await service.cancelOpenSetupsWhilePaused(customerId);

      expect(peakInFlight).toBe(10);
      expect(vi.mocked(stripe.setupIntents.cancel).mock.calls).toEqual(openIntents.map(({ id }) => [id]));
    });

    it("keeps canceling and reports the setup intent Stripe would not cancel", async () => {
      const attempts = Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) => refusedAttempt({ createdAt: secondsAgo(60 + index) }));
      const refusedIntent = setupIntent({ attempts });
      const untouchedIntent = setupIntent({ attempts: [] });
      const { service, stripe, customerId, logger } = setup({ paymentIntents: [], setupIntents: [refusedIntent, untouchedIntent] });
      const error = new Error("This SetupIntent's status changed");
      vi.mocked(stripe.setupIntents.cancel).mockRejectedValueOnce(error);

      await service.cancelOpenSetupsWhilePaused(customerId);

      expect(stripe.setupIntents.cancel).toHaveBeenCalledWith(untouchedIntent.id);
      expect(logger.warn).toHaveBeenCalledWith({ event: "PAUSED_SETUP_INTENT_CANCEL_FAILED", setupIntentId: refusedIntent.id, error });
    });
  });

  describe("assertMayCharge", () => {
    it("allows a payment method that was not refused recently", async () => {
      const refusedMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) => refused({ paymentMethodId: refusedMethodId, secondsAgo: 60 + index }))
      });

      await expect(service.assertMayCharge(customerId, `pm_${faker.string.alphanumeric(10)}`)).resolves.toBeUndefined();
    });

    it("refuses a payment method the bank refused repeatedly", async () => {
      const paymentMethodId = `pm_${faker.string.alphanumeric(10)}`;
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: REFUSALS_PER_PAYMENT_METHOD }, (_, index) => refused({ paymentMethodId, secondsAgo: 60 + index }))
      });

      await expect(service.assertMayCharge(customerId, paymentMethodId)).rejects.toMatchObject({
        status: 402,
        errorCode: PAYMENT_METHOD_REFUSED_ERROR_CODE,
        errorType: "payment_error"
      });
    });

    it("refuses every payment method while payments are paused and says when to retry", async () => {
      const { service, customerId } = setup({
        paymentIntents: Array.from({ length: MAX_REFUSALS_PER_WINDOW }, (_, index) =>
          refused({ paymentMethodId: `pm_${faker.string.alphanumeric(10)}`, secondsAgo: 60 + index })
        )
      });

      const error = await service.assertMayCharge(customerId, `pm_${faker.string.alphanumeric(10)}`).catch(caught => caught);

      expect(error).toMatchObject({ status: 429, errorCode: PAYMENTS_PAUSED_ERROR_CODE, errorType: "payment_error" });
      const retryAfterSeconds = Number(error.headers["Retry-After"]);
      expect(retryAfterSeconds).toBeGreaterThan(0);
      expect(retryAfterSeconds).toBeLessThanOrEqual(REFUSAL_WINDOW_MS / 1000);
    });
  });

  function secondsAgo(seconds: number): number {
    return Math.floor(Date.now() / 1000) - seconds;
  }

  function refused(input: { paymentMethodId: string; secondsAgo: number; metadata?: Record<string, string> }) {
    return createConsolePaymentIntent({
      id: `pi_${faker.string.alphanumeric(14)}`,
      status: "requires_payment_method",
      created: secondsAgo(input.secondsAgo),
      payment_method: null,
      metadata: input.metadata ?? createConsoleMetadata(),
      last_payment_error: { type: "card_error", code: "card_declined", payment_method: { id: input.paymentMethodId } as Stripe.PaymentMethod }
    });
  }

  function succeeded(input: { secondsAgo: number; metadata?: Record<string, string> }) {
    return createConsolePaymentIntent({
      id: `pi_${faker.string.alphanumeric(14)}`,
      status: "succeeded",
      created: secondsAgo(input.secondsAgo),
      payment_method: `pm_${faker.string.alphanumeric(10)}`,
      metadata: input.metadata ?? createConsoleMetadata()
    });
  }

  function createConsolePaymentIntent(overrides: Partial<Stripe.PaymentIntent>) {
    return createTestPaymentIntent({ metadata: createConsoleMetadata(), ...overrides });
  }

  function createConsoleMetadata() {
    return { internal_transaction_id: faker.string.uuid() };
  }

  function setupIntent(input: { attempts: Stripe.SetupAttempt[]; status?: Stripe.SetupIntent.Status }) {
    const id = `seti_${faker.string.alphanumeric(14)}`;
    return {
      intent: mock<Stripe.SetupIntent>({ id, status: input.status ?? "requires_payment_method", latest_attempt: input.attempts[0] ?? null }),
      id,
      attempts: input.attempts
    };
  }

  function setupAttempt(input: { createdAt: number; setupError: Partial<Stripe.SetupAttempt.SetupError> | null }) {
    return mock<Stripe.SetupAttempt>({ created: Math.floor(input.createdAt), setup_error: input.setupError as Stripe.SetupAttempt.SetupError | null });
  }

  function refusedAttempt(input: { createdAt: number }) {
    return setupAttempt({ createdAt: input.createdAt, setupError: { type: "card_error", code: "card_declined" } });
  }

  function setup(input: { paymentIntents: Stripe.PaymentIntent[]; setupIntents?: ReturnType<typeof setupIntent>[]; now?: Date }) {
    if (input.now) {
      vi.useFakeTimers({ now: input.now, toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
    }
    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });
    vi.spyOn(stripe.paymentIntents, "list").mockResolvedValue({
      object: "list",
      data: input.paymentIntents,
      has_more: false,
      url: "/v1/payment_intents",
      lastResponse: { headers: {}, requestId: "req_test", statusCode: 200 }
    });
    const setupIntents = input.setupIntents ?? [];
    const autoPagingToArray = vi.fn().mockResolvedValue(setupIntents.map(({ intent }) => intent));
    const listSetupIntents: Pick<Stripe.ApiListPromise<Stripe.SetupIntent>, "autoPagingToArray"> = { autoPagingToArray };
    vi.spyOn(stripe.setupIntents, "list").mockReturnValue(listSetupIntents as Stripe.ApiListPromise<Stripe.SetupIntent>);
    vi.spyOn(stripe.setupAttempts, "list").mockImplementation(params => {
      const attempts = setupIntents.find(({ id }) => id === params?.setup_intent)?.attempts ?? [];
      return Promise.resolve(mock<Stripe.ApiList<Stripe.SetupAttempt>>({ data: attempts })) as Stripe.ApiListPromise<Stripe.SetupAttempt>;
    });
    vi.spyOn(stripe.setupIntents, "cancel").mockResolvedValue(mock<Stripe.Response<Stripe.SetupIntent>>());
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new PaymentRefusalService(stripe, () => logger);
    const customerId = `cus_${faker.string.alphanumeric(14)}`;

    return { service, stripe, customerId, logger, autoPagingToArray };
  }
});
