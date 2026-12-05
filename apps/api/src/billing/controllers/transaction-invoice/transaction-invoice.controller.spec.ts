import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";
import createError from "http-errors";
import { container } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import type { StripeTransactionRepository } from "@src/billing/repositories";
import type { CardPaymentInvoiceService } from "@src/billing/services/card-payment-invoice/card-payment-invoice.service";
import type { PayerService } from "@src/billing/services/payer/payer.service";
import { TransactionInvoiceController } from "./transaction-invoice.controller";

import { generateDatabaseStripeTransaction } from "@test/seeders/database-stripe-transaction.seeder";
import { createTeamPayer } from "@test/seeders/payer.seeder";
import { createTestInvoice } from "@test/seeders/stripe-test-data.seeder";

describe(TransactionInvoiceController.name, () => {
  describe("getInvoicePdf", () => {
    it("issues the invoice of a payment of the current payer and returns its PDF", async () => {
      const { controller, stripeTransactionRepository, cardPaymentInvoiceService, authService, payer } = setup();
      const transaction = generateDatabaseStripeTransaction({ status: "succeeded" });
      const invoice = createTestInvoice({ id: "in_1" });
      const pdf = { content: new Blob(["%PDF"]).stream(), filename: "Invoice-0001.pdf" };
      stripeTransactionRepository.findOwnedById.mockResolvedValue(transaction);
      cardPaymentInvoiceService.issueInvoice.mockResolvedValue(invoice);
      cardPaymentInvoiceService.fetchPdf.mockResolvedValue(pdf);

      const result = await controller.getInvoicePdf(transaction.id);

      expect(stripeTransactionRepository.findOwnedById).toHaveBeenCalledWith(transaction.id, { organizationId: payer.team!.id });
      expect(authService.throwUnlessCan).toHaveBeenCalledWith("create", "StripePayment");
      expect(cardPaymentInvoiceService.issueInvoice).toHaveBeenCalledWith(transaction);
      expect(cardPaymentInvoiceService.fetchPdf).toHaveBeenCalledWith(invoice);
      expect(result).toBe(pdf);
    });

    it("lets a reader download an invoice the payment already has paid", async () => {
      const { controller, stripeTransactionRepository, cardPaymentInvoiceService, authService } = setup({ deniedRule: "create:StripePayment" });
      const transaction = generateDatabaseStripeTransaction({ stripeInvoiceId: "in_existing" });
      const paid = createTestInvoice({ id: "in_existing" });
      const pdf = { content: new Blob(["%PDF"]).stream(), filename: "Invoice-0001.pdf" };
      stripeTransactionRepository.findOwnedById.mockResolvedValue(transaction);
      cardPaymentInvoiceService.findPaidInvoice.mockResolvedValue(paid);
      cardPaymentInvoiceService.fetchPdf.mockResolvedValue(pdf);

      const result = await controller.getInvoicePdf(transaction.id);

      expect(cardPaymentInvoiceService.findPaidInvoice).toHaveBeenCalledWith(transaction);
      expect(authService.throwUnlessCan).not.toHaveBeenCalledWith("create", "StripePayment");
      expect(cardPaymentInvoiceService.issueInvoice).not.toHaveBeenCalled();
      expect(cardPaymentInvoiceService.fetchPdf).toHaveBeenCalledWith(paid);
      expect(result).toBe(pdf);
    });

    it("refuses a reader who would have to finish an invoice that is not paid yet", async () => {
      const { controller, stripeTransactionRepository, cardPaymentInvoiceService } = setup({ deniedRule: "create:StripePayment" });
      stripeTransactionRepository.findOwnedById.mockResolvedValue(generateDatabaseStripeTransaction({ stripeInvoiceId: "in_draft" }));
      cardPaymentInvoiceService.findPaidInvoice.mockResolvedValue(undefined);

      await expect(controller.getInvoicePdf("tx-1")).rejects.toMatchObject({ status: 403 });
      expect(cardPaymentInvoiceService.issueInvoice).not.toHaveBeenCalled();
    });

    it("refuses a reader who asks for an invoice the payment does not have yet", async () => {
      const { controller, stripeTransactionRepository, cardPaymentInvoiceService } = setup({ deniedRule: "create:StripePayment" });
      stripeTransactionRepository.findOwnedById.mockResolvedValue(generateDatabaseStripeTransaction({ stripeInvoiceId: null }));

      await expect(controller.getInvoicePdf("tx-1")).rejects.toMatchObject({ status: 403 });
      expect(cardPaymentInvoiceService.issueInvoice).not.toHaveBeenCalled();
    });

    it("reports a transaction the current payer does not own", async () => {
      const { controller, stripeTransactionRepository, cardPaymentInvoiceService } = setup();
      stripeTransactionRepository.findOwnedById.mockResolvedValue(undefined);

      await expect(controller.getInvoicePdf("tx-other")).rejects.toMatchObject({ status: 404, message: "Transaction not found" });
      expect(cardPaymentInvoiceService.issueInvoice).not.toHaveBeenCalled();
    });

    it("refuses a caller who cannot read the billing", async () => {
      const { controller, stripeTransactionRepository } = setup({ deniedRule: "read:StripePayment" });

      await expect(Promise.resolve().then(() => controller.getInvoicePdf("tx-1"))).rejects.toMatchObject({ status: 403 });
      expect(stripeTransactionRepository.findOwnedById).not.toHaveBeenCalled();
    });
  });

  function setup(input: { deniedRule?: string } = {}) {
    const payer = createTeamPayer();
    const payerService = mock<PayerService>();
    payerService.getCurrentPayer.mockResolvedValue(payer);
    const stripeTransactionRepository = mock<StripeTransactionRepository>();
    const cardPaymentInvoiceService = mock<CardPaymentInvoiceService>();
    const authService = mock<AuthService>({ isAuthenticated: true });
    authService.throwUnlessCan.mockImplementation((action, subject) => {
      if (`${action}:${subject}` === input.deniedRule) {
        throw createError(403);
      }
    });
    container.register(AuthService, { useValue: authService });
    const controller = new TransactionInvoiceController(authService, payerService, stripeTransactionRepository, cardPaymentInvoiceService);

    return { controller, payerService, stripeTransactionRepository, cardPaymentInvoiceService, authService, payer };
  }
});
