import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation, TeamReservationInvoice } from "@src/queries/useTeamReservationsQuery";
import type { DEPENDENCIES } from "./ReservationInvoicesView";
import { ReservationInvoicesView } from "./ReservationInvoicesView";

import { render, screen, within } from "@testing-library/react";

describe(ReservationInvoicesView.name, () => {
  it("lists each sent invoice with its due date, status and amount, and links an unpaid one to Stripe's page to pay", () => {
    setup({ invoices: [OPEN, PAID] });

    const [, openRow, paidRow] = screen.getAllByRole("row");
    expect(openRow).toHaveTextContent("RES-0002Dec 1, 2026Dec 31, 2026Due$11,866.56Pay");
    expect(within(openRow).getByRole("link", { name: "Pay" })).toHaveAttribute("href", "https://invoice.stripe.com/i/open");
    expect(within(openRow).getByRole("link", { name: "Pay" })).toHaveAttribute("target", "_blank");
    expect(paidRow).toHaveTextContent("RES-0001Nov 1, 2026Dec 1, 2026Paid$24,300View");
  });

  it("shows the invoice's amount and what's left on a partly paid invoice", () => {
    setup({ invoices: [{ ...OPEN, amountRemainingCents: 500_000 }] });

    expect(screen.getAllByRole("row")[1]).toHaveTextContent("$11,866.56$5,000 left");
  });

  it("shows a paid invoice's amount, not the nothing left to pay", () => {
    setup({ invoices: [PAID] });

    expect(screen.getAllByRole("row")[1]).toHaveTextContent("$24,300");
    expect(screen.getAllByRole("row")[1]).not.toHaveTextContent("left");
  });

  it("never asks the customer to pay a month their deposit already covers, while Stripe still shows it open", () => {
    setup({ invoices: [{ ...OPEN, prepaid: true, amountRemainingCents: 500_000 }] });

    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent("Prepaid$11,866.56View");
    expect(within(row).queryByRole("link", { name: "Pay" })).not.toBeInTheDocument();
    expect(row).not.toHaveTextContent("left");
  });

  it("marks an unpaid invoice past its due date as overdue", () => {
    setup({ invoices: [{ ...OPEN, dueDate: "2026-12-08T00:00:00.000Z" }] });

    expect(screen.getByText("10 days overdue")).toBeInTheDocument();
  });

  it("shows no link without Stripe's page, and a dash without a number or due date", () => {
    setup({ invoices: [{ ...OPEN, payUrl: null, number: null, dueDate: null }] });

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("-Dec 1, 2026-Due");
  });

  it("says no invoice was sent yet for a team with a reservation", () => {
    setup({ invoices: [] });

    expect(screen.getByText("Reservation invoices")).toBeInTheDocument();
    expect(screen.getByText(/No invoices yet/)).toBeInTheDocument();
  });

  it("says when the invoices can't be loaded, and waits while they load", () => {
    const { rerender } = setup({ isError: true });
    expect(screen.getByText(/Couldn't load your reservation invoices/)).toBeInTheDocument();

    rerender({ isLoading: true });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
  });

  it("says the invoices can't be loaded when the team's reservations can't be, instead of hiding the section", () => {
    setup({ reservationsError: true, invoices: [OPEN] });

    expect(screen.getByText("Couldn't load your reservation invoices. Refresh the page to try again.")).toBeInTheDocument();
  });

  it("shows nothing for a team without a reservation", () => {
    const { container } = setup({ reservations: [], invoices: [OPEN] });

    expect(container).toBeEmptyDOMElement();
  });

  function setup(input: {
    reservations?: TeamReservation[];
    reservationsError?: boolean;
    invoices?: TeamReservationInvoice[];
    isLoading?: boolean;
    isError?: boolean;
  }) {
    const dependenciesFor = (state: typeof input): typeof DEPENDENCIES => ({
      useTeamReservationsQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>(), {
          data: state.reservationsError ? undefined : state.reservations ?? [RESERVATION],
          isError: state.reservationsError ?? false
        }),
      useReservationInvoicesQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useReservationInvoicesQuery>>(), {
          data: state.isLoading || state.isError ? undefined : state.invoices,
          isLoading: state.isLoading ?? false,
          isError: state.isError ?? false
        }),
      useNow: () => NOW
    });
    const view = render(<ReservationInvoicesView dependencies={dependenciesFor(input)} />);

    return { ...view, rerender: (state: typeof input) => view.rerender(<ReservationInvoicesView dependencies={dependenciesFor(state)} />) };
  }
});

const NOW = new Date("2026-12-18T12:00:00.000Z");

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 8,
  startsAt: "2026-11-01T00:00:00.000Z",
  endsAt: "2027-10-31T00:00:00.000Z",
  monthlyFeeCents: 2_430_000
};

const OPEN: TeamReservationInvoice = {
  id: "in_open",
  reservationId: "reservation-1",
  number: "RES-0002",
  status: "open",
  prepaid: false,
  amountDueCents: 1_186_656,
  amountRemainingCents: 1_186_656,
  createdAt: "2026-12-01T00:00:00.000Z",
  dueDate: "2026-12-31T00:00:00.000Z",
  payUrl: "https://invoice.stripe.com/i/open"
};

const PAID: TeamReservationInvoice = {
  ...OPEN,
  id: "in_paid",
  number: "RES-0001",
  status: "paid",
  amountDueCents: 2_430_000,
  amountRemainingCents: 0,
  createdAt: "2026-11-01T00:00:00.000Z",
  dueDate: "2026-12-01T00:00:00.000Z",
  payUrl: "https://invoice.stripe.com/i/paid"
};
