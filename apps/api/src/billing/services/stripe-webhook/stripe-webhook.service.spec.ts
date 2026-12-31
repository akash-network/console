import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { AutoRechargeSucceeded } from "@src/billing/events/auto-recharge-succeeded";
import { CreditsAdded } from "@src/billing/events/credits-added";
import { FirstPurchaseBonusGranted } from "@src/billing/events/first-purchase-bonus-granted";
import { FirstPurchaseBonusWindowOpened } from "@src/billing/events/first-purchase-bonus-window-opened";
import type { PaymentMethodService } from "@src/billing/services/payment-method/payment-method.service";
import type { PaymentRefusalService } from "@src/billing/services/payment-refusal/payment-refusal.service";
import type { StripeService } from "@src/billing/services/stripe/stripe.service";
import type { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import { StripeWebhookService } from "@src/billing/services/stripe-webhook/stripe-webhook.service";
import type { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";

describe(StripeWebhookService.name, () => {
  describe("routeStripeEvent", () => {
    it("verifies the signature against the raw body before dispatching", async () => {
      const { service, stripe } = setup("payment_intent.succeeded");

      await service.routeStripeEvent("sig_1", "raw-body");

      expect(stripe.constructWebhookEvent).toHaveBeenCalledWith("raw-body", "sig_1");
    });

    it("routes payment_intent.succeeded to settlePaymentIntent", async () => {
      const { service, event, stripeTransaction } = setup("payment_intent.succeeded");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.settlePaymentIntent).toHaveBeenCalledWith(event);
    });

    it.each(["invoice.paid", "invoice.payment_succeeded"] as const)("routes %s to settleInvoice", async type => {
      const { service, event, stripeTransaction } = setup(type);

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.settleInvoice).toHaveBeenCalledWith(event);
    });

    it("routes payment_intent.payment_failed to failPaymentIntent", async () => {
      const { service, event, stripeTransaction } = setup("payment_intent.payment_failed");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.failPaymentIntent).toHaveBeenCalledWith(event);
    });

    it("routes payment_intent.canceled to cancelPaymentIntent", async () => {
      const { service, event, stripeTransaction } = setup("payment_intent.canceled");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.cancelPaymentIntent).toHaveBeenCalledWith(event);
    });

    it("routes charge.refunded to refundCharge", async () => {
      const { service, event, stripeTransaction } = setup("charge.refunded");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.refundCharge).toHaveBeenCalledWith(event);
    });

    it("routes charge.dispute.created to recordDisputeOpened", async () => {
      const { service, event, stripeTransaction } = setup("charge.dispute.created");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.recordDisputeOpened).toHaveBeenCalledWith(event);
    });

    it("routes charge.dispute.funds_withdrawn to recordDisputeFundsWithdrawn", async () => {
      const { service, event, stripeTransaction } = setup("charge.dispute.funds_withdrawn");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.recordDisputeFundsWithdrawn).toHaveBeenCalledWith(event);
      expect(stripeTransaction.recordDisputeOpened).not.toHaveBeenCalled();
      expect(stripeTransaction.recordDisputeClosed).not.toHaveBeenCalled();
    });

    it("routes charge.dispute.closed to recordDisputeClosed", async () => {
      const { service, event, stripeTransaction } = setup("charge.dispute.closed");

      await service.routeStripeEvent("sig", "body");

      expect(stripeTransaction.recordDisputeClosed).toHaveBeenCalledWith(event);
    });

    it("routes payment_method.attached to syncAttachedFromEvent", async () => {
      const { service, event, paymentMethodService } = setup("payment_method.attached");

      await service.routeStripeEvent("sig", "body");

      expect(paymentMethodService.syncAttachedFromEvent).toHaveBeenCalledWith(event);
    });

    it("routes payment_method.detached to removeDetachedFromEvent", async () => {
      const { service, event, paymentMethodService } = setup("payment_method.detached");

      await service.routeStripeEvent("sig", "body");

      expect(paymentMethodService.removeDetachedFromEvent).toHaveBeenCalledWith(event);
    });

    it("publishes a first-purchase bonus event when settlePaymentIntent grants one", async () => {
      const { service, stripeTransaction, domainEventsService } = setup("payment_intent.succeeded");
      const bonusGrant = { userId: "user_1", bonusAmountCents: 1500, paidAmountCents: 15000 };
      stripeTransaction.settlePaymentIntent.mockResolvedValue({ bonusGrant });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledWith(new FirstPurchaseBonusGranted(bonusGrant));
    });

    it("publishes a first-purchase bonus event when settleInvoice grants one", async () => {
      const { service, stripeTransaction, domainEventsService } = setup("invoice.paid");
      const bonusGrant = { userId: "user_1", bonusAmountCents: 1000, paidAmountCents: 10000 };
      stripeTransaction.settleInvoice.mockResolvedValue({ bonusGrant });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledWith(new FirstPurchaseBonusGranted(bonusGrant));
    });

    it.each(["payment_intent.succeeded", "invoice.paid"] as const)("publishes the opening of a bonus window when a %s settlement opens one", async type => {
      const { service, stripeTransaction, domainEventsService } = setup(type);
      const bonusWindowOpened = { userId: "user_1", reason: "small_first_purchase" as const, closesAt: "2026-10-26T18:00:00.000Z" };
      stripeTransaction.settlePaymentIntent.mockResolvedValue({ bonusWindowOpened });
      stripeTransaction.settleInvoice.mockResolvedValue({ bonusWindowOpened });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledExactlyOnceWith(new FirstPurchaseBonusWindowOpened(bonusWindowOpened));
    });

    it("publishes an auto-recharge event when settlePaymentIntent settles one", async () => {
      const { service, stripeTransaction, domainEventsService } = setup("payment_intent.succeeded");
      const autoRecharge = { userId: "user_1", transactionId: "txn-1", amountCents: 5000 };
      stripeTransaction.settlePaymentIntent.mockResolvedValue({ autoRecharge });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledWith(new AutoRechargeSucceeded(autoRecharge));
    });

    it("publishes both events when the settlement returns a bonus and an auto recharge", async () => {
      const { service, stripeTransaction, domainEventsService } = setup("payment_intent.succeeded");
      const bonusGrant = { userId: "user_1", bonusAmountCents: 1500, paidAmountCents: 15000 };
      const autoRecharge = { userId: "user_1", transactionId: "txn-1", amountCents: 5000 };
      stripeTransaction.settlePaymentIntent.mockResolvedValue({ bonusGrant, autoRecharge });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledWith(new FirstPurchaseBonusGranted(bonusGrant));
      expect(domainEventsService.publish).toHaveBeenCalledWith(new AutoRechargeSucceeded(autoRecharge));
    });

    it.each(["payment_intent.succeeded", "invoice.paid"] as const)("publishes a credits-added event when a %s settlement credits the wallet", async type => {
      const { service, stripeTransaction, domainEventsService } = setup(type);
      const creditsAdded = {
        userId: "user_1",
        transactionId: "txn-1",
        source: "payment_intent" as const,
        isAutoRecharge: false,
        paidAmountCents: 5000,
        bonusAmountCents: 0
      };
      stripeTransaction.settlePaymentIntent.mockResolvedValue({ creditsAdded });
      stripeTransaction.settleInvoice.mockResolvedValue({ creditsAdded });

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).toHaveBeenCalledExactlyOnceWith(new CreditsAdded(creditsAdded));
    });

    it("does not publish when the settlement returns an empty outcome", async () => {
      const { service, stripeTransaction, domainEventsService } = setup("payment_intent.succeeded");
      stripeTransaction.settlePaymentIntent.mockResolvedValue({});

      await service.routeStripeEvent("sig", "body");

      expect(domainEventsService.publish).not.toHaveBeenCalled();
    });

    it.each([
      ["id", "cus_1"],
      ["expanded customer", { id: "cus_1" }]
    ])("cancels the open setups of a paused customer on a failed setup naming it by %s", async (_, customer) => {
      const { service, paymentRefusalService } = setup("setup_intent.setup_failed", { customer });

      await service.routeStripeEvent("sig", "body");

      expect(paymentRefusalService.cancelOpenSetupsWhilePaused).toHaveBeenCalledExactlyOnceWith("cus_1");
    });

    it("ignores a failed setup that belongs to no customer", async () => {
      const { service, paymentRefusalService } = setup("setup_intent.setup_failed", { customer: null });

      await service.routeStripeEvent("sig", "body");

      expect(paymentRefusalService.cancelOpenSetupsWhilePaused).not.toHaveBeenCalled();
    });

    it("rethrows when a handler fails", async () => {
      const { service, stripeTransaction } = setup("charge.refunded");
      const error = new Error("boom");
      stripeTransaction.refundCharge.mockRejectedValue(error);

      await expect(service.routeStripeEvent("sig", "body")).rejects.toBe(error);
    });
  });

  function setup(type: Stripe.Event["type"], object: Record<string, unknown> = {}) {
    const stripe = mock<StripeService>();
    const stripeTransaction = mock<StripeTransactionService>({
      settlePaymentIntent: vi.fn().mockResolvedValue({}),
      settleInvoice: vi.fn().mockResolvedValue({})
    });
    const paymentMethodService = mock<PaymentMethodService>();
    const domainEventsService = mock<DomainEventsService>();

    const paymentRefusalService = mock<PaymentRefusalService>();

    const event = { id: "evt_1", type, data: { object: { object: "obj", ...object } } } as unknown as Stripe.Event;
    stripe.constructWebhookEvent.mockReturnValue(event);

    const service = new StripeWebhookService(stripe, stripeTransaction, paymentMethodService, paymentRefusalService, domainEventsService);

    return { service, event, stripe, stripeTransaction, paymentMethodService, paymentRefusalService, domainEventsService };
  }
});
