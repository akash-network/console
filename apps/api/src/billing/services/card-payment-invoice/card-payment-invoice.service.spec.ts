import type { LoggerService } from "@akashnetwork/logging";
import { faker } from "@faker-js/faker";
import Stripe from "stripe";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { StripeTransactionRepository } from "@src/billing/repositories";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { CardPaymentInvoiceService, INVOICE_LINE_DESCRIPTION, NOT_INVOICEABLE_MESSAGE } from "./card-payment-invoice.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { createTestInvoice, createTestPaymentIntent } from "@test/seeders/stripe-test-data.seeder";

describe(CardPaymentInvoiceService.name, () => {
  describe("issueInvoice", () => {
    it("issues an invoice dated at the payment and pays it with that payment", async () => {
      const { service, stripe, stripeTransactionRepository, logger } = setup();
      const transaction = createCardPayment({ amount: 2500, organizationId: faker.string.uuid() });
      vi.spyOn(stripe.paymentIntents, "retrieve").mockResolvedValue(
        createTestPaymentIntent({ id: transaction.stripePaymentIntentId!, customer: "cus_buyer", currency: "usd", created: 1_760_000_000 })
      );
      const create = vi.spyOn(stripe.invoices, "create").mockResolvedValue(createTestInvoice({ id: "in_new", status: "draft", customer: "cus_buyer" }));
      const createItem = vi.spyOn(stripe.invoiceItems, "create").mockResolvedValue(mock<Stripe.Response<Stripe.InvoiceItem>>());
      const finalize = vi.spyOn(stripe.invoices, "finalizeInvoice").mockResolvedValue(createTestInvoice({ id: "in_new", status: "open" }));
      const paid = createTestInvoice({ id: "in_new", status: "paid" });
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment").mockResolvedValue(paid);

      const result = await service.issueInvoice(transaction);

      expect(result).toBe(paid);
      expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith(transaction.stripePaymentIntentId);
      expect(create).toHaveBeenCalledWith(
        {
          customer: "cus_buyer",
          currency: "usd",
          collection_method: "charge_automatically",
          auto_advance: false,
          pending_invoice_items_behavior: "exclude",
          effective_at: 1_760_000_000,
          metadata: {
            internal_transaction_id: transaction.id,
            product: "compute",
            user_id: transaction.userId,
            organization_id: transaction.organizationId
          }
        },
        { idempotencyKey: `card-payment-invoice-${transaction.id}` }
      );
      expect(stripeTransactionRepository.updateById).toHaveBeenCalledWith(transaction.id, { stripeInvoiceId: "in_new" });
      expect(createItem).toHaveBeenCalledWith(
        {
          customer: "cus_buyer",
          invoice: "in_new",
          price_data: { product: "prod_compute", currency: "usd", unit_amount: 2500 },
          description: INVOICE_LINE_DESCRIPTION
        },
        { idempotencyKey: `card-payment-invoice-item-${transaction.id}` }
      );
      expect(finalize).toHaveBeenCalledWith("in_new", { auto_advance: false });
      expect(attachPayment).toHaveBeenCalledWith("in_new", { payment_intent: transaction.stripePaymentIntentId });
      expect(createItem.mock.invocationCallOrder[0]).toBeLessThan(finalize.mock.invocationCallOrder[0]);
      expect(finalize.mock.invocationCallOrder[0]).toBeLessThan(attachPayment.mock.invocationCallOrder[0]);
      expect(logger.info).toHaveBeenCalledWith({ event: "CARD_PAYMENT_INVOICE_ISSUED", transactionId: transaction.id, invoiceId: "in_new" });
    });

    it("invoices the customer of an expanded payment intent", async () => {
      const { service, stripe } = setup();
      const transaction = createCardPayment();
      vi.spyOn(stripe.paymentIntents, "retrieve").mockResolvedValue(createTestPaymentIntent({ customer: mock<Stripe.Customer>({ id: "cus_expanded" }) }));
      const create = vi.spyOn(stripe.invoices, "create").mockResolvedValue(createTestInvoice({ status: "paid" }));

      await service.issueInvoice(transaction);

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_expanded" }), expect.anything());
    });

    it("refuses to invoice a payment that has no Stripe customer", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.paymentIntents, "retrieve").mockResolvedValue(createTestPaymentIntent({ customer: null }));
      const create = vi.spyOn(stripe.invoices, "create");

      await expect(service.issueInvoice(createCardPayment())).rejects.toThrow("Payment has no Stripe customer to invoice");
      expect(create).not.toHaveBeenCalled();
    });

    it("returns the invoice already paid for the payment without changing it", async () => {
      const { service, stripe } = setup();
      const paid = createTestInvoice({ id: "in_paid", status: "paid" });
      const retrieve = vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(paid);
      const create = vi.spyOn(stripe.invoices, "create");
      const finalize = vi.spyOn(stripe.invoices, "finalizeInvoice");
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment");

      const result = await service.issueInvoice(createCardPayment({ stripeInvoiceId: "in_paid" }));

      expect(result).toBe(paid);
      expect(retrieve).toHaveBeenCalledWith("in_paid");
      expect(create).not.toHaveBeenCalled();
      expect(finalize).not.toHaveBeenCalled();
      expect(attachPayment).not.toHaveBeenCalled();
    });

    it("keeps serving the paid invoice of a payment refunded after it was issued", async () => {
      const { service, stripe } = setup();
      const paid = createTestInvoice({ id: "in_refunded", status: "paid" });
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(paid);

      const result = await service.issueInvoice(createCardPayment({ status: "refunded", stripeInvoiceId: "in_refunded" }));

      expect(result).toBe(paid);
    });

    it("refuses to finish the invoice of a payment refunded before it was paid", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_open", status: "open" }));
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment");

      await expect(service.issueInvoice(createCardPayment({ status: "refunded", stripeInvoiceId: "in_open" }))).rejects.toMatchObject({
        status: 400,
        message: NOT_INVOICEABLE_MESSAGE
      });
      expect(attachPayment).not.toHaveBeenCalled();
    });

    it("never looks up the invoice of a coupon claim", async () => {
      const { service, stripe } = setup();
      const retrieve = vi.spyOn(stripe.invoices, "retrieve");

      await expect(service.issueInvoice(createCardPayment({ type: "coupon_claim", stripeInvoiceId: "in_coupon" }))).rejects.toMatchObject({ status: 400 });
      expect(retrieve).not.toHaveBeenCalled();
    });

    it("pays an invoice an earlier attempt finalized but did not pay", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      const transaction = createCardPayment({ stripeInvoiceId: "in_open" });
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_open", status: "open" }));
      const finalize = vi.spyOn(stripe.invoices, "finalizeInvoice");
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment").mockResolvedValue(createTestInvoice({ id: "in_open", status: "paid" }));

      await service.issueInvoice(transaction);

      expect(finalize).not.toHaveBeenCalled();
      expect(attachPayment).toHaveBeenCalledWith("in_open", { payment_intent: transaction.stripePaymentIntentId });
      expect(stripeTransactionRepository.updateById).not.toHaveBeenCalled();
    });

    it("finalizes a draft that already has its line without adding it again", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(
        createTestInvoice({ id: "in_draft", status: "draft", lines: { object: "list", data: [mock<Stripe.InvoiceLineItem>()], has_more: false, url: "" } })
      );
      const createItem = vi.spyOn(stripe.invoiceItems, "create");
      const finalize = vi.spyOn(stripe.invoices, "finalizeInvoice").mockResolvedValue(createTestInvoice({ id: "in_draft", status: "open" }));
      vi.spyOn(stripe.invoices, "attachPayment").mockResolvedValue(createTestInvoice({ id: "in_draft", status: "paid" }));

      await service.issueInvoice(createCardPayment({ stripeInvoiceId: "in_draft" }));

      expect(createItem).not.toHaveBeenCalled();
      expect(finalize).toHaveBeenCalledWith("in_draft", { auto_advance: false });
    });

    it("carries on from where a concurrent call left the invoice when Stripe refuses a step it already took", async () => {
      const { service, stripe } = setup();
      const transaction = createCardPayment({ stripeInvoiceId: "in_race" });
      vi.spyOn(stripe.invoices, "retrieve")
        .mockResolvedValueOnce(
          createTestInvoice({ id: "in_race", status: "draft", lines: { object: "list", data: [mock<Stripe.InvoiceLineItem>()], has_more: false, url: "" } })
        )
        .mockResolvedValueOnce(createTestInvoice({ id: "in_race", status: "open" }));
      vi.spyOn(stripe.invoices, "finalizeInvoice").mockRejectedValue(createInvalidRequestError("This invoice is already finalized"));
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment").mockResolvedValue(createTestInvoice({ id: "in_race", status: "paid" }));

      const result = await service.issueInvoice(transaction);

      expect(result.status).toBe("paid");
      expect(stripe.invoices.retrieve).toHaveBeenNthCalledWith(2, "in_race");
      expect(attachPayment).toHaveBeenCalledWith("in_race", { payment_intent: transaction.stripePaymentIntentId });
    });

    it("rethrows a refused step when the invoice has not moved on", async () => {
      const { service, stripe } = setup();
      const refusal = createInvalidRequestError("The PaymentIntent is already attached to another invoice");
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_stuck", status: "open" }));
      vi.spyOn(stripe.invoices, "attachPayment").mockRejectedValue(refusal);

      await expect(service.issueInvoice(createCardPayment({ stripeInvoiceId: "in_stuck" }))).rejects.toBe(refusal);
      expect(stripe.invoices.retrieve).toHaveBeenCalledTimes(2);
    });

    it("rethrows any other failure without reading the invoice again", async () => {
      const { service, stripe } = setup();
      const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Stripe is down" });
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_outage", status: "open" }));
      vi.spyOn(stripe.invoices, "attachPayment").mockRejectedValue(outage);

      await expect(service.issueInvoice(createCardPayment({ stripeInvoiceId: "in_outage" }))).rejects.toBe(outage);
      expect(stripe.invoices.retrieve).toHaveBeenCalledTimes(1);
    });

    it("fails when the payment leaves the invoice unpaid", async () => {
      const { service, stripe, logger } = setup();
      const transaction = createCardPayment({ stripeInvoiceId: "in_short" });
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_short", status: "open" }));
      vi.spyOn(stripe.invoices, "attachPayment").mockResolvedValue(createTestInvoice({ id: "in_short", status: "open" }));

      await expect(service.issueInvoice(transaction)).rejects.toThrow(`Invoice in_short for transaction ${transaction.id} ended up open instead of paid`);
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("fails for an invoice that was voided", async () => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_void", status: "void" }));
      const attachPayment = vi.spyOn(stripe.invoices, "attachPayment");

      await expect(service.issueInvoice(createCardPayment({ stripeInvoiceId: "in_void" }))).rejects.toThrow("ended up void instead of paid");
      expect(attachPayment).not.toHaveBeenCalled();
    });

    it.each([
      { case: "a coupon claim", overrides: { type: "coupon_claim" as const } },
      { case: "a manual credit", overrides: { type: "manual_credit" as const } },
      { case: "a failed card payment", overrides: { status: "failed" as const } },
      { case: "a pending card payment", overrides: { status: "pending" as const } },
      { case: "a refunded card payment", overrides: { status: "refunded" as const } },
      { case: "a card payment with no payment intent", overrides: { stripePaymentIntentId: null } }
    ])("refuses to invoice $case", async ({ overrides }) => {
      const { service, stripe } = setup();
      const retrieve = vi.spyOn(stripe.paymentIntents, "retrieve");

      await expect(service.issueInvoice(createCardPayment(overrides))).rejects.toMatchObject({ status: 400, message: NOT_INVOICEABLE_MESSAGE });
      expect(retrieve).not.toHaveBeenCalled();
    });
  });

  describe("fetchPdf", () => {
    it("streams the PDF Stripe renders for the invoice, named after the invoice number", async () => {
      const { service } = setup();
      const fetchPdf = spyOnFetch(new Response("%PDF-1.7", { status: 200 }));

      const pdf = await service.fetchPdf(createTestInvoice({ id: "in_1", number: "ABCD1234-0001", invoice_pdf: "https://pay.stripe.com/invoice/in_1/pdf" }));

      expect(fetchPdf).toHaveBeenCalledWith("https://pay.stripe.com/invoice/in_1/pdf", { signal: expect.any(AbortSignal) });
      expect(pdf.filename).toBe("Invoice-ABCD1234-0001.pdf");
      expect(await new Response(pdf.content).text()).toBe("%PDF-1.7");
    });

    it("names the PDF after the invoice id when Stripe has not numbered the invoice", async () => {
      const { service } = setup();
      spyOnFetch(new Response("%PDF-1.7", { status: 200 }));

      const pdf = await service.fetchPdf(
        createTestInvoice({ id: "in_unnumbered", number: null, invoice_pdf: "https://pay.stripe.com/invoice/in_unnumbered/pdf" })
      );

      expect(pdf.filename).toBe("Invoice-in_unnumbered.pdf");
    });

    it("fails for an invoice Stripe has no PDF for, without fetching anything", async () => {
      const { service } = setup();
      const fetchPdf = spyOnFetch(new Response("%PDF-1.7"));

      await expect(service.fetchPdf(createTestInvoice({ id: "in_draft", invoice_pdf: null }))).rejects.toThrow("Invoice in_draft has no PDF");
      expect(fetchPdf).not.toHaveBeenCalled();
    });

    it("fails when Stripe does not return the PDF, releasing the error body", async () => {
      const { service } = setup();
      const failure = new Response("unavailable", { status: 503 });
      const cancel = vi.spyOn(failure.body!, "cancel");
      spyOnFetch(failure);

      await expect(service.fetchPdf(createTestInvoice({ id: "in_1", invoice_pdf: "https://pay.stripe.com/invoice/in_1/pdf" }))).rejects.toThrow(
        "Stripe returned 503 for the PDF of invoice in_1"
      );
      expect(cancel).toHaveBeenCalled();
    });

    it("fails when Stripe answers without a body", async () => {
      const { service } = setup();
      spyOnFetch(new Response(null, { status: 200 }));

      await expect(service.fetchPdf(createTestInvoice({ id: "in_1", invoice_pdf: "https://pay.stripe.com/invoice/in_1/pdf" }))).rejects.toThrow(
        "Stripe returned 200 for the PDF of invoice in_1"
      );
    });

    function spyOnFetch(response: Response) {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
      onTestFinished(() => fetchSpy.mockRestore());

      return fetchSpy;
    }
  });

  describe("findPaidInvoice", () => {
    it("returns the paid invoice the payment records", async () => {
      const { service, stripe } = setup();
      const paid = createTestInvoice({ id: "in_paid", status: "paid" });
      const retrieve = vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(paid);

      const result = await service.findPaidInvoice(createCardPayment({ stripeInvoiceId: "in_paid" }));

      expect(result).toBe(paid);
      expect(retrieve).toHaveBeenCalledWith("in_paid");
    });

    it.each(["draft", "open"] as const)("returns nothing for a recorded invoice that is still %s", async status => {
      const { service, stripe } = setup();
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_unpaid", status }));

      const result = await service.findPaidInvoice(createCardPayment({ stripeInvoiceId: "in_unpaid" }));

      expect(result).toBeUndefined();
    });

    it.each([
      { case: "a card payment without an invoice", overrides: { stripeInvoiceId: null } },
      { case: "a coupon claim", overrides: { type: "coupon_claim" as const, stripeInvoiceId: "in_coupon" } }
    ])("returns nothing for $case without asking Stripe", async ({ overrides }) => {
      const { service, stripe } = setup();
      const retrieve = vi.spyOn(stripe.invoices, "retrieve");

      const result = await service.findPaidInvoice(createCardPayment(overrides));

      expect(result).toBeUndefined();
      expect(retrieve).not.toHaveBeenCalled();
    });
  });

  describe("issueInvoiceForTransaction", () => {
    it("issues the invoice of the transaction it loads", async () => {
      const { service, stripe, stripeTransactionRepository } = setup();
      const transaction = createCardPayment({ stripeInvoiceId: "in_loaded" });
      stripeTransactionRepository.findById.mockResolvedValue(transaction);
      vi.spyOn(stripe.invoices, "retrieve").mockResolvedValue(createTestInvoice({ id: "in_loaded", status: "paid" }));

      const result = await service.issueInvoiceForTransaction(transaction.id);

      expect(stripeTransactionRepository.findById).toHaveBeenCalledWith(transaction.id);
      expect(result.id).toBe("in_loaded");
    });

    it("reports a transaction that does not exist", async () => {
      const { service, stripeTransactionRepository } = setup();
      stripeTransactionRepository.findById.mockResolvedValue(undefined);

      await expect(service.issueInvoiceForTransaction(faker.string.uuid())).rejects.toMatchObject({ status: 404, message: "Transaction not found" });
    });
  });

  function createCardPayment(overrides: Parameters<typeof generateDatabaseStripeTransaction>[0] = {}) {
    return generateDatabaseStripeTransaction({
      type: "payment_intent",
      status: "succeeded",
      stripePaymentIntentId: `pi_${faker.string.alphanumeric(14)}`,
      ...overrides
    });
  }

  function createInvalidRequestError(message: string) {
    return new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message });
  }

  function setup() {
    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    const logger = mock<LoggerService>();
    const service = new CardPaymentInvoiceService(
      stripe,
      stripeTransactionRepository,
      mockConfigService<BillingConfigService>({ STRIPE_PRODUCT_ID: "prod_compute" }),
      () => logger
    );

    return { service, stripe, stripeTransactionRepository, logger };
  }
});
