import { z } from "@hono/zod-openapi";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";

export const RESERVATION_ID_HEADER = "x-reservation-id";
export const RESERVATION_NOT_AVAILABLE_MESSAGE = "This reservation isn't available to this team";
export const RESERVATION_NOT_IN_TERM_MESSAGE = "This reservation's term doesn't include today";
export const RESERVATION_WITHOUT_WALLET_MESSAGE = "This reservation has no wallet yet";

/** The reservation a request acts on, and the wallet that signs for it. */
export interface ReservationContext {
  reservationId: string;
  walletId: number;
}

const uuidSchema = z.guid();

/**
 * A request names the reservation it deploys on in a header. The id alone grants nothing: the reservation must belong to the
 * team the request acts for, be within its term, and already have its wallet. Without the flag the header is ignored, so the
 * request runs exactly as one that never sent it.
 */
@singleton()
export class ReservationContextResolver {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly featureFlagsService: FeatureFlagsService,
    private readonly reservationRepository: ReservationRepository,
    private readonly userWalletRepository: UserWalletRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ReservationContextResolver.name });
  }

  async resolve(input: {
    reservationHeader: string | undefined;
    organizationContext: OrganizationContext | undefined;
  }): Promise<ReservationContext | undefined> {
    const { reservationHeader, organizationContext } = input;
    if (!reservationHeader) return undefined;
    if (!this.featureFlagsService.isEnabled(FeatureFlags.RESERVATIONS)) return undefined;

    const organizationId = organizationContext?.organizationId;
    const reservation =
      organizationId && uuidSchema.safeParse(reservationHeader).success ? await this.reservationRepository.findById(reservationHeader) : undefined;

    if (!reservation || reservation.organizationId !== organizationId) {
      this.logger.warn({ event: "RESERVATION_CONTEXT_REFUSED", reason: "not_this_team", organizationId, reservationId: reservationHeader });
      throw createError(403, RESERVATION_NOT_AVAILABLE_MESSAGE);
    }

    const today = new Date().toISOString().slice(0, 10);
    if (today < reservation.startsAt || today > reservation.endsAt) {
      this.logger.warn({ event: "RESERVATION_CONTEXT_REFUSED", reason: "outside_term", organizationId, reservationId: reservation.id });
      throw createError(403, RESERVATION_NOT_IN_TERM_MESSAGE);
    }

    const wallet = await this.userWalletRepository.findOneByReservationId(reservation.id);
    if (!wallet) {
      this.logger.warn({ event: "RESERVATION_CONTEXT_REFUSED", reason: "no_wallet", organizationId, reservationId: reservation.id });
      throw createError(403, RESERVATION_WITHOUT_WALLET_MESSAGE);
    }

    return { reservationId: reservation.id, walletId: wallet.id };
  }
}
