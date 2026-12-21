import { mock } from "@akashnetwork/dev-config/test/mock";
import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";

import type { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { ReservationFundingOutput } from "@src/billing/repositories/reservation-funding/reservation-funding.repository";
import type { ReservationFundingService } from "@src/billing/services/reservation-funding/reservation-funding.service";
import type { WalletInitializerService } from "@src/billing/services/wallet-initializer/wallet-initializer.service";
import { ReservationWalletController } from "./reservation-wallet.controller";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ReservationWalletController.name, () => {
  it("funds the reservation named in the path with the body's invoice, amount and actor, and answers the funding", async () => {
    const { controller, reservationFundingService, funding } = setup();
    reservationFundingService.fund.mockResolvedValue(funding);
    const data = { stripeInvoiceId: funding.stripeInvoiceId, amountCents: funding.amountCents, fundedBy: funding.fundedBy };

    const response = await controller.fund(funding.reservationId, { data });

    expect(reservationFundingService.fund).toHaveBeenCalledWith({ reservationId: funding.reservationId, ...data });
    expect(response).toEqual({ data: responseOf(funding) });
  });

  it("lists the reservation's fundings", async () => {
    const { controller, reservationFundingService, funding } = setup();
    reservationFundingService.list.mockResolvedValue([funding]);

    await expect(controller.listFundings(funding.reservationId)).resolves.toEqual({ data: [responseOf(funding)] });
    expect(reservationFundingService.list).toHaveBeenCalledWith(funding.reservationId);
  });

  function responseOf(funding: ReservationFundingOutput) {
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

  function setup() {
    const reservationFundingService = mock<ReservationFundingService>();
    const controller = new ReservationWalletController(mock<ReservationRepository>(), mock<WalletInitializerService>(), reservationFundingService);
    const funding: ReservationFundingOutput = {
      id: faker.string.uuid(),
      reservationId: faker.string.uuid(),
      stripeInvoiceId: `in_${faker.string.alphanumeric(14)}`,
      address: createAkashAddress(),
      amountCents: 103_000,
      status: "landed",
      txHash: faker.string.hexadecimal({ length: 64, prefix: "" }),
      fundedBy: faker.internet.email(),
      createdAt: faker.date.recent()
    };

    return { controller, reservationFundingService, funding };
  }
});
