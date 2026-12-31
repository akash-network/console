import { singleton } from "tsyringe";

import { Protected } from "@src/auth/services/auth.service";
import type { TeamReservationInvoicesResponse, TeamReservationsResponse } from "@src/billing/http-schemas/team-reservation.schema";
import { PayerService } from "@src/billing/services/payer/payer.service";
import { TeamReservationService } from "@src/billing/services/team-reservation/team-reservation.service";

/** Reservations belong to teams: a personal account has none. Anyone who reads the team's billing history reads them. */
@singleton()
export class TeamReservationController {
  constructor(
    private readonly payerService: PayerService,
    private readonly teamReservationService: TeamReservationService
  ) {}

  @Protected([{ action: "read", subject: "StripePayment" }])
  async list(): Promise<TeamReservationsResponse> {
    const payer = await this.payerService.getCurrentPayer();
    if (!payer.team) return { data: [] };

    return { data: await this.teamReservationService.listForTeam(payer.team.id) };
  }

  @Protected([{ action: "read", subject: "StripePayment" }])
  async listInvoices(): Promise<TeamReservationInvoicesResponse> {
    const payer = await this.payerService.getCurrentPayer();
    if (!payer.team) return { data: [] };

    return { data: await this.teamReservationService.listInvoices(payer.team.id, payer.stripeCustomerId) };
  }
}
