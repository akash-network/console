import type Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ReservationOutput, ReservationRepository } from "@src/billing/repositories";
import { TeamReservationService } from "./team-reservation.service";

const TEAM_ID = "1a2b3c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d";
const CUSTOMER = "cus_team";

describe(TeamReservationService.name, () => {
  describe("listForTeam", () => {
    it("returns the team's reservations earliest first, without Stripe's or staff's fields", async () => {
      const { service, repository } = setup({
        reservations: [reservation({ id: "later", startsAt: "2027-06-01" }), reservation({ id: "earlier", startsAt: "2027-01-01" })]
      });

      const result = await service.listForTeam(TEAM_ID);

      expect(repository.find).toHaveBeenCalledWith({ organizationId: TEAM_ID });
      expect(result.map(listed => listed.id)).toEqual(["earlier", "later"]);
      expect(result[0]).toEqual({
        id: "earlier",
        providerAddress: "akash1provider",
        gpuModel: "a100",
        gpuCount: 2,
        startsAt: "2027-01-01",
        endsAt: "2027-07-31",
        monthlyFeeCents: 100_000
      });
    });
  });

  describe("listInvoices", () => {
    it("lists only invoices already sent, of each reservation's subscription, for the team's customer, newest first", async () => {
      const { service, stripe } = setup({
        reservations: [reservation({ id: "r1", stripeSubscriptionId: "sub_1" }), reservation({ id: "r2", stripeSubscriptionId: "sub_2" })],
        pages: {
          sub_1: [
            [
              invoice({ id: "in_draft", status: "draft", created: 30 }),
              invoice({ id: "in_open", status: "open", created: 10, due_date: 2_000_000, hosted_invoice_url: "https://invoice.stripe.com/i/open" }),
              invoice({ id: "in_void", status: "void", created: 40 })
            ]
          ],
          sub_2: [[invoice({ id: "in_prepaid", status: "paid", created: 20, amount_remaining: 0, metadata: { prepaid: "true" } })]]
        }
      });

      const result = await service.listInvoices(TEAM_ID, CUSTOMER);

      expect(stripe.invoices.list).toHaveBeenCalledWith({ subscription: "sub_1", customer: CUSTOMER, limit: 100 });
      expect(stripe.invoices.list).toHaveBeenCalledWith({ subscription: "sub_2", customer: CUSTOMER, limit: 100 });
      expect(result).toEqual([
        {
          id: "in_prepaid",
          reservationId: "r2",
          number: "INV-in_prepaid",
          status: "paid",
          prepaid: true,
          amountDueCents: 100_000,
          amountRemainingCents: 0,
          createdAt: new Date(20_000).toISOString(),
          dueDate: null,
          payUrl: null
        },
        {
          id: "in_open",
          reservationId: "r1",
          number: "INV-in_open",
          status: "open",
          prepaid: false,
          amountDueCents: 100_000,
          amountRemainingCents: 100_000,
          createdAt: new Date(10_000).toISOString(),
          dueDate: new Date(2_000_000_000).toISOString(),
          payUrl: "https://invoice.stripe.com/i/open"
        }
      ]);
    });

    it("links a prepaid month still open to its PDF, never to Stripe's page that would take a second payment", async () => {
      const prepaid = {
        metadata: { prepaid: "true" },
        hosted_invoice_url: "https://invoice.stripe.com/i/pay",
        invoice_pdf: "https://pay.stripe.com/invoice/pdf"
      };
      const { service } = setup({
        pages: { sub_1: [[invoice({ id: "in_open", status: "open", ...prepaid }), invoice({ id: "in_paid", status: "paid", ...prepaid })]] }
      });

      expect((await service.listInvoices(TEAM_ID, CUSTOMER)).map(listed => listed.payUrl)).toEqual([
        "https://pay.stripe.com/invoice/pdf",
        "https://invoice.stripe.com/i/pay"
      ]);
    });

    it("keeps an uncollectible invoice: the customer still owes it", async () => {
      const { service } = setup({ pages: { sub_1: [[invoice({ id: "in_bad", status: "uncollectible" })]] } });

      expect((await service.listInvoices(TEAM_ID, CUSTOMER)).map(listed => listed.status)).toEqual(["uncollectible"]);
    });

    it("follows Stripe's pages until the last one", async () => {
      const { service, stripe } = setup({
        pages: { sub_1: [[invoice({ id: "in_a", created: 2 })], [invoice({ id: "in_b", created: 1 })]] }
      });

      const result = await service.listInvoices(TEAM_ID, CUSTOMER);

      expect(result.map(listed => listed.id)).toEqual(["in_a", "in_b"]);
      expect(stripe.invoices.list).toHaveBeenLastCalledWith({ subscription: "sub_1", customer: CUSTOMER, limit: 100, starting_after: "in_a" });
    });

    it("stops at an empty page that says there's more", async () => {
      const { service, stripe } = setup({ pages: { sub_1: [[]] }, hasMoreOnLast: true });

      expect(await service.listInvoices(TEAM_ID, CUSTOMER)).toEqual([]);
      expect(stripe.invoices.list).toHaveBeenCalledTimes(1);
    });

    it("skips an invoice Stripe sent without an id", async () => {
      const { service } = setup({ pages: { sub_1: [[invoice({ id: undefined })]] } });

      expect(await service.listInvoices(TEAM_ID, CUSTOMER)).toEqual([]);
    });

    it("skips reservations without a subscription, and asks Stripe nothing for them", async () => {
      const { service, stripe } = setup({ reservations: [reservation({ stripeSubscriptionId: null })] });

      expect(await service.listInvoices(TEAM_ID, CUSTOMER)).toEqual([]);
      expect(stripe.invoices.list).not.toHaveBeenCalled();
    });

    it("returns none for a team without a Stripe customer, without looking", async () => {
      const { service, repository, stripe } = setup();

      expect(await service.listInvoices(TEAM_ID, null)).toEqual([]);
      expect(repository.find).not.toHaveBeenCalled();
      expect(stripe.invoices.list).not.toHaveBeenCalled();
    });
  });

  function reservation(overrides: Partial<ReservationOutput> = {}): ReservationOutput {
    return {
      id: "r1",
      organizationId: TEAM_ID,
      providerAddress: "akash1provider",
      gpuModel: "a100",
      gpuCount: 2,
      startsAt: "2027-02-01",
      endsAt: "2027-07-31",
      monthlyFeeCents: 100_000,
      stripeSubscriptionId: "sub_1",
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      ...overrides
    };
  }

  function invoice(overrides: Partial<Stripe.Invoice> & { id?: string } = {}): Stripe.Invoice {
    const id = "id" in overrides ? overrides.id : "in_1";
    return {
      status: "open",
      number: id ? `INV-${id}` : null,
      amount_due: 100_000,
      amount_remaining: 100_000,
      created: 1,
      due_date: null,
      hosted_invoice_url: null,
      invoice_pdf: null,
      metadata: {},
      ...overrides,
      id
    } as Stripe.Invoice;
  }

  function setup(input: { reservations?: ReservationOutput[]; pages?: Record<string, Stripe.Invoice[][]>; hasMoreOnLast?: boolean } = {}) {
    const repository = mock<ReservationRepository>();
    repository.find.mockResolvedValue(input.reservations ?? [reservation()]);

    const stripe = { invoices: mock<Stripe.InvoicesResource>() };
    const served: Record<string, number> = {};
    stripe.invoices.list.mockImplementation((async (params: Stripe.InvoiceListParams) => {
      const pages = input.pages?.[params.subscription!] ?? [[]];
      const index = served[params.subscription!] ?? 0;
      served[params.subscription!] = index + 1;
      return { data: pages[index] ?? [], has_more: index < pages.length - 1 || !!input.hasMoreOnLast };
    }) as unknown as typeof stripe.invoices.list);

    const service = new TeamReservationService(repository, stripe as unknown as Stripe);
    return { service, repository, stripe };
  }
});
