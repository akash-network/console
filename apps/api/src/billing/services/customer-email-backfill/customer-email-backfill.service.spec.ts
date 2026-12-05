import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import Stripe from "stripe";

import type { CustomerService } from "@src/billing/services/customer/customer.service";
import type { CreateLogger } from "@src/core";
import { CustomerEmailBackfillService } from "./customer-email-backfill.service";

describe(CustomerEmailBackfillService.name, () => {
  it("fills in the customers that have no email and leaves the ones that have one alone", async () => {
    const { service, customerService, listCustomers } = setup({ emailByCustomerId: { cus_empty: "alice@example.com", cus_blank: "bob@example.com" } });
    listCustomers.mockResolvedValueOnce(
      customerPage([
        { id: "cus_empty", email: null },
        { id: "cus_filled", email: "kept@example.com" },
        { id: "cus_blank", email: "" }
      ])
    );

    const result = await service.run({ dryRun: false });

    expect(customerService.findEmailOfCustomer.mock.calls).toEqual([["cus_empty"], ["cus_blank"]]);
    expect(customerService.setEmail.mock.calls).toEqual([
      ["cus_empty", "alice@example.com"],
      ["cus_blank", "bob@example.com"]
    ]);
    expect(result).toEqual({ filled: 2, unresolved: 0 });
  });

  it("walks every page of customers, starting each one after the last customer of the page before", async () => {
    const { service, customerService, listCustomers } = setup({ emailByCustomerId: { cus_1: "one@example.com", cus_3: "three@example.com" } });
    listCustomers
      .mockResolvedValueOnce(
        customerPage(
          [
            { id: "cus_1", email: null },
            { id: "cus_2", email: "kept@example.com" },
            { id: "cus_last_of_page", email: "also-kept@example.com" }
          ],
          { hasMore: true }
        )
      )
      .mockResolvedValueOnce(customerPage([{ id: "cus_3", email: null }]));

    const result = await service.run({ dryRun: false });

    expect(listCustomers.mock.calls).toEqual([[{ limit: 100, starting_after: undefined }], [{ limit: 100, starting_after: "cus_last_of_page" }]]);
    expect(customerService.setEmail.mock.calls).toEqual([
      ["cus_1", "one@example.com"],
      ["cus_3", "three@example.com"]
    ]);
    expect(result).toEqual({ filled: 2, unresolved: 0 });
  });

  it("counts and logs a customer nobody in Console holds an email for, without writing to it", async () => {
    const { service, customerService, listCustomers, logger } = setup({ emailByCustomerId: { cus_known: "alice@example.com" } });
    listCustomers.mockResolvedValueOnce(
      customerPage([
        { id: "cus_orphan", email: null },
        { id: "cus_known", email: null }
      ])
    );

    const result = await service.run({ dryRun: false });

    expect(customerService.setEmail.mock.calls).toEqual([["cus_known", "alice@example.com"]]);
    expect(logger.info).toHaveBeenCalledWith({ event: "STRIPE_CUSTOMER_EMAIL_UNRESOLVED", customerId: "cus_orphan" });
    expect(logger.info).not.toHaveBeenCalledWith({ event: "STRIPE_CUSTOMER_EMAIL_UNRESOLVED", customerId: "cus_known" });
    expect(result).toEqual({ filled: 1, unresolved: 1 });
  });

  it("carries on past a customer whose address Stripe refuses, counting it as unresolved", async () => {
    const { service, customerService, listCustomers, logger } = setup({ emailByCustomerId: { cus_refused: "not-an-address", cus_next: "bob@example.com" } });
    listCustomers.mockResolvedValueOnce(
      customerPage([
        { id: "cus_refused", email: null },
        { id: "cus_next", email: null }
      ])
    );
    customerService.setEmail.mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "email_invalid", message: "Invalid email address: not-an-address" })
    );

    const result = await service.run({ dryRun: false });

    expect(customerService.setEmail.mock.calls).toEqual([
      ["cus_refused", "not-an-address"],
      ["cus_next", "bob@example.com"]
    ]);
    expect(logger.warn).toHaveBeenCalledWith({ event: "STRIPE_CUSTOMER_EMAIL_REFUSED", customerId: "cus_refused", code: "email_invalid" });
    expect(result).toEqual({ filled: 1, unresolved: 1 });
  });

  it("stops on any other Stripe failure, so an outage is not counted as customers without an address", async () => {
    const { service, customerService, listCustomers } = setup({ emailByCustomerId: { cus_1: "one@example.com", cus_2: "two@example.com" } });
    const outage = new Stripe.errors.StripeAPIError({ type: "api_error", message: "Stripe is down" });
    listCustomers.mockResolvedValueOnce(
      customerPage([
        { id: "cus_1", email: null },
        { id: "cus_2", email: null }
      ])
    );
    customerService.setEmail.mockRejectedValueOnce(outage);

    await expect(service.run({ dryRun: false })).rejects.toBe(outage);
    expect(customerService.setEmail).toHaveBeenCalledTimes(1);
  });

  it("counts what a dry run would fill without writing to Stripe", async () => {
    const { service, customerService, listCustomers } = setup({ emailByCustomerId: { cus_empty: "alice@example.com" } });
    listCustomers.mockResolvedValueOnce(
      customerPage([
        { id: "cus_empty", email: null },
        { id: "cus_orphan", email: null }
      ])
    );

    const result = await service.run({ dryRun: true });

    expect(customerService.setEmail).not.toHaveBeenCalled();
    expect(result).toEqual({ filled: 1, unresolved: 1 });
  });

  it.each([true, false])("logs the totals of the run under its own name (dry run: %s)", async dryRun => {
    const { service, listCustomers, logger, createLogger } = setup({ emailByCustomerId: { cus_empty: "alice@example.com" } });
    listCustomers.mockResolvedValueOnce(customerPage([{ id: "cus_empty", email: null }]));

    await service.run({ dryRun });

    expect(createLogger).toHaveBeenCalledWith({ context: "CustomerEmailBackfillService" });
    expect(logger.info).toHaveBeenCalledWith({ event: "STRIPE_CUSTOMER_EMAIL_BACKFILL", filled: 1, unresolved: 0, dryRun });
  });

  function customerPage(customers: { id: string; email: string | null }[], { hasMore }: { hasMore: boolean } = { hasMore: false }) {
    return mock<Stripe.Response<Stripe.ApiList<Stripe.Customer>>>({
      data: customers.map(customer => mock<Stripe.Customer>(customer)),
      has_more: hasMore
    });
  }

  function setup(input: { emailByCustomerId: Record<string, string> }) {
    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });
    const listCustomers = vi.spyOn(stripe.customers, "list");
    const customerService = mock<CustomerService>();
    customerService.findEmailOfCustomer.mockImplementation(async customerId => input.emailByCustomerId[customerId]);
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new CustomerEmailBackfillService(stripe, customerService, createLogger);

    return { service, customerService, listCustomers, logger, createLogger };
  }
});
