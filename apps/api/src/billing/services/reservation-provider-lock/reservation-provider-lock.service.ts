import type { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import type { EncodeObject } from "@cosmjs/proto-signing";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

export const RESERVATION_PROVIDER_LOCKED_MESSAGE = "This wallet belongs to a reservation with another provider";

@singleton()
export class ReservationProviderLockService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly reservationRepository: ReservationRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ReservationProviderLockService.name });
  }

  /** A reservation prepays one provider, so its wallet may only lease from that provider. */
  async assertMayLease(walletId: number, messages: readonly EncodeObject[]): Promise<void> {
    const providers = leaseProvidersOf(messages);
    if (!providers.length) return;

    const reservation = await this.reservationRepository.findByWalletId(walletId);
    if (!reservation) return;

    const refusedProvider = providers.find(provider => provider !== reservation.providerAddress);
    if (refusedProvider === undefined) return;

    this.logger.warn({
      event: "RESERVATION_PROVIDER_LOCKED",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId,
      provider: refusedProvider
    });

    throw createError(403, RESERVATION_PROVIDER_LOCKED_MESSAGE);
  }
}

function leaseProvidersOf(messages: readonly EncodeObject[]): string[] {
  return messages
    .filter((message): message is { typeUrl: string; value: MsgCreateLease } => message.typeUrl.endsWith(".MsgCreateLease"))
    .map(message => message.value.bidId?.provider ?? "");
}
