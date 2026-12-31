import type Stripe from "stripe";
import { inject, singleton } from "tsyringe";

import type { TeamReservation, TeamReservationInvoice } from "@src/billing/http-schemas/team-reservation.schema";
import { STRIPE_CLIENT } from "@src/billing/providers/stripe-client.provider";
import { ReservationRepository } from "@src/billing/repositories";

/** Set by staff on a month the contract's prepayment covers: it is paid from the deposit, so the customer owes nothing for it. */
const PREPAID_METADATA_KEY = "prepaid";
const PAGE_SIZE = 100;
const VISIBLE_STATUSES = ["open", "paid", "uncollectible"] as const;
type VisibleStatus = (typeof VISIBLE_STATUSES)[number];

/**
 * What a team sees of its reservations: the terms staff recorded, and the invoices staff already sent. A month still waiting
 * as a draft, and a voided one, never show: the customer only sees what it was asked to pay.
 */
@singleton()
export class TeamReservationService {
  constructor(
    private readonly reservationRepository: ReservationRepository,
    @inject(STRIPE_CLIENT) private readonly stripe: Stripe
  ) {}

  async listForTeam(teamId: string): Promise<TeamReservation[]> {
    const reservations = await this.reservationRepository.find({ organizationId: teamId });

    return reservations
      .map(({ id, providerAddress, gpuModel, gpuCount, startsAt, endsAt, monthlyFeeCents }) => ({
        id,
        providerAddress,
        gpuModel,
        gpuCount,
        startsAt,
        endsAt,
        monthlyFeeCents
      }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  /** Only invoices billed to the team's own Stripe customer are listed, newest first. */
  async listInvoices(teamId: string, stripeCustomerId: string | null | undefined): Promise<TeamReservationInvoice[]> {
    if (!stripeCustomerId) return [];

    const reservations = await this.reservationRepository.find({ organizationId: teamId });
    const perReservation = await Promise.all(
      reservations.flatMap(reservation =>
        reservation.stripeSubscriptionId ? [this.#sentInvoices(reservation.id, reservation.stripeSubscriptionId, stripeCustomerId)] : []
      )
    );

    return perReservation.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async #sentInvoices(reservationId: string, subscription: string, customer: string): Promise<TeamReservationInvoice[]> {
    const invoices: TeamReservationInvoice[] = [];

    for (let startingAfter: string | undefined; ; ) {
      const page = await this.stripe.invoices.list({ subscription, customer, limit: PAGE_SIZE, ...(startingAfter ? { starting_after: startingAfter } : {}) });

      for (const invoice of page.data) {
        if (invoice.id && isVisible(invoice.status)) invoices.push(toTeamInvoice(reservationId, invoice, invoice.status));
      }

      startingAfter = page.data.at(-1)?.id;
      if (!page.has_more || !startingAfter) return invoices;
    }
  }
}

function isVisible(status: Stripe.Invoice.Status | null): status is VisibleStatus {
  return VISIBLE_STATUSES.some(visible => visible === status);
}

function toTeamInvoice(reservationId: string, invoice: Stripe.Invoice, status: VisibleStatus): TeamReservationInvoice {
  const prepaid = invoice.metadata?.[PREPAID_METADATA_KEY] === "true";
  return {
    id: invoice.id ?? "",
    reservationId,
    number: invoice.number ?? null,
    status,
    prepaid,
    amountDueCents: invoice.amount_due,
    amountRemainingCents: invoice.amount_remaining,
    createdAt: toIso(invoice.created),
    dueDate: invoice.due_date ? toIso(invoice.due_date) : null,
    payUrl: linkThatTakesNoSecondPayment(invoice, prepaid, status) ?? null
  };
}

/** Stripe's hosted page takes a payment while the invoice is open, and the deposit already paid a prepaid month. */
function linkThatTakesNoSecondPayment(invoice: Stripe.Invoice, prepaid: boolean, status: VisibleStatus) {
  return prepaid && status === "open" ? invoice.invoice_pdf : invoice.hosted_invoice_url;
}

function toIso(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString();
}
