import createError from "http-errors";
import { singleton } from "tsyringe";

import type {
  ReservationFundingListResponse,
  ReservationFundingRequest,
  ReservationFundingResponse,
  ReservationWalletResponse
} from "@src/billing/http-schemas/reservation-wallet.schema";
import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { ReservationFundingOutput } from "@src/billing/repositories/reservation-funding/reservation-funding.repository";
import { ReservationFundingService } from "@src/billing/services/reservation-funding/reservation-funding.service";
import { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";

@singleton()
export class ReservationWalletController {
  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly walletInitializerService: WalletInitializerService,
    private readonly reservationFundingService: ReservationFundingService
  ) {}

  async ensure(reservationId: string): Promise<ReservationWalletResponse> {
    const reservation = await this.reservationRepository.findById(reservationId);

    if (!reservation) {
      throw createError(404, "Reservation not found");
    }

    const wallet = await this.walletInitializerService.ensureReservationWallet(reservation);

    return { data: { id: wallet.id, address: wallet.address, reservationId: reservation.id } };
  }

  async fund(reservationId: string, { data }: ReservationFundingRequest): Promise<ReservationFundingResponse> {
    return { data: toFundingResponse(await this.reservationFundingService.fund({ reservationId, ...data })) };
  }

  async listFundings(reservationId: string): Promise<ReservationFundingListResponse> {
    return { data: (await this.reservationFundingService.list(reservationId)).map(toFundingResponse) };
  }
}

function toFundingResponse(funding: ReservationFundingOutput): ReservationFundingResponse["data"] {
  return {
    id: funding.id,
    reservationId: funding.reservationId,
    stripeInvoiceId: funding.stripeInvoiceId,
    address: funding.address,
    amountCents: funding.amountCents,
    status: funding.status,
    txHash: funding.txHash,
    fundedBy: funding.fundedBy,
    createdAt: funding.createdAt.toISOString()
  };
}
