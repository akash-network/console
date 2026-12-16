import createError from "http-errors";
import { singleton } from "tsyringe";

import type { ReservationWalletResponse } from "@src/billing/http-schemas/reservation-wallet.schema";
import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";

@singleton()
export class ReservationWalletController {
  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly walletInitializerService: WalletInitializerService
  ) {}

  async ensure(reservationId: string): Promise<ReservationWalletResponse> {
    const reservation = await this.reservationRepository.findById(reservationId);

    if (!reservation) {
      throw createError(404, "Reservation not found");
    }

    const wallet = await this.walletInitializerService.ensureReservationWallet(reservation);

    return { data: { id: wallet.id, address: wallet.address, reservationId: reservation.id } };
  }
}
