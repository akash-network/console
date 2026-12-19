import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";
import createError from "http-errors";
import { container } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import type { TeamReservation, TeamReservationInvoice } from "@src/billing/http-schemas/team-reservation.schema";
import type { PayerService } from "@src/billing/services/payer/payer.service";
import type { TeamReservationService } from "@src/billing/services/team-reservation/team-reservation.service";
import { TeamReservationController } from "./team-reservation.controller";

import { createTeamPayer, createUserPayer } from "@test/seeders/payer.seeder";

describe(TeamReservationController.name, () => {
  describe("list", () => {
    it("returns the active team's reservations", async () => {
      const { controller, service, payer } = setup();
      service.listForTeam.mockResolvedValue([RESERVATION]);

      expect(await controller.list()).toEqual({ data: [RESERVATION] });
      expect(service.listForTeam).toHaveBeenCalledWith(payer.team!.id);
    });

    it("returns none for a personal account, without looking", async () => {
      const { controller, service } = setup({ personal: true });

      expect(await controller.list()).toEqual({ data: [] });
      expect(service.listForTeam).not.toHaveBeenCalled();
    });

    it("refuses a caller who can't read the team's billing history", async () => {
      const { controller, service } = setup({ deniedRule: "read:StripePayment" });

      await expect(Promise.resolve().then(() => controller.list())).rejects.toMatchObject({ status: 403 });
      expect(service.listForTeam).not.toHaveBeenCalled();
    });
  });

  describe("listInvoices", () => {
    it("returns the invoices billed to the team's Stripe customer", async () => {
      const { controller, service, payer } = setup();
      service.listInvoices.mockResolvedValue([INVOICE]);

      expect(await controller.listInvoices()).toEqual({ data: [INVOICE] });
      expect(service.listInvoices).toHaveBeenCalledWith(payer.team!.id, payer.stripeCustomerId);
    });

    it("returns none for a personal account, without looking", async () => {
      const { controller, service } = setup({ personal: true });

      expect(await controller.listInvoices()).toEqual({ data: [] });
      expect(service.listInvoices).not.toHaveBeenCalled();
    });

    it("refuses a caller who can't read the team's billing history", async () => {
      const { controller } = setup({ deniedRule: "read:StripePayment" });

      await expect(Promise.resolve().then(() => controller.listInvoices())).rejects.toMatchObject({ status: 403 });
    });
  });

  const RESERVATION: TeamReservation = {
    id: "5d2f0c3a-8b1e-4f6a-9c7d-2e1b0a9f8e7d",
    providerAddress: "akash1provider",
    gpuModel: "a100",
    gpuCount: 2,
    startsAt: "2027-02-01",
    endsAt: "2027-07-31",
    monthlyFeeCents: 100_000
  };

  const INVOICE: TeamReservationInvoice = {
    id: "in_1",
    reservationId: RESERVATION.id,
    number: "INV-1",
    status: "open",
    prepaid: false,
    amountDueCents: 100_000,
    amountRemainingCents: 100_000,
    createdAt: "2027-02-01T00:00:00.000Z",
    dueDate: "2027-03-03T00:00:00.000Z",
    payUrl: "https://invoice.stripe.com/i/1"
  };

  function setup(input: { personal?: boolean; deniedRule?: string } = {}) {
    const payer = input.personal ? createUserPayer() : createTeamPayer();
    const payerService = mock<PayerService>();
    payerService.getCurrentPayer.mockResolvedValue(payer);
    const service = mock<TeamReservationService>();
    const authService = mock<AuthService>({ isAuthenticated: true });
    authService.throwUnlessCan.mockImplementation((action, subject) => {
      if (`${action}:${subject}` === input.deniedRule) {
        throw createError(403);
      }
    });
    container.register(AuthService, { useValue: authService });
    const controller = new TeamReservationController(payerService, service);

    return { controller, service, payer };
  }
});
