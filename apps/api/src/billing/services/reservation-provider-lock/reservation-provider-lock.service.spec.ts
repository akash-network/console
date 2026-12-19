import { MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { mock } from "@akashnetwork/dev-config/test/mock";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";

import type { ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { RESERVATION_PROVIDER_LOCKED_MESSAGE, ReservationProviderLockService } from "./reservation-provider-lock.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ReservationProviderLockService.name, () => {
  it("lets an on-demand wallet lease from any provider", async () => {
    const { service } = setup({ reservation: undefined });

    await expect(service.assertMayLease(7, [leaseMessageFor(createAkashAddress())])).resolves.toBeUndefined();
  });

  it("lets a reservation's wallet lease from the reserved provider", async () => {
    const { service, reservation } = setup();

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)])).resolves.toBeUndefined();
  });

  it("refuses a reservation's wallet a lease from another provider and logs who asked for which provider", async () => {
    const { service, reservation, logger } = setup();
    const otherProvider = createAkashAddress();

    await expect(service.assertMayLease(7, [leaseMessageFor(otherProvider)])).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_PROVIDER_LOCKED_MESSAGE
    });

    expect(logger.warn).toHaveBeenCalledWith({
      event: "RESERVATION_PROVIDER_LOCKED",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId: 7,
      provider: otherProvider
    });
  });

  it("refuses the whole batch when any one lease is for another provider", async () => {
    const { service, reservation } = setup();

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress), leaseMessageFor(createAkashAddress())])).rejects.toMatchObject({
      status: 403
    });
  });

  it("refuses a lease that names no provider", async () => {
    const { service } = setup();
    const message: EncodeObject = { typeUrl: `/${MsgCreateLease.$type}`, value: MsgCreateLease.fromPartial({}) };

    await expect(service.assertMayLease(7, [message])).rejects.toMatchObject({ status: 403 });
  });

  it("reads no reservation when no message creates a lease", async () => {
    const { service, reservationRepository } = setup();
    const message: EncodeObject = { typeUrl: `/${MsgCreateDeployment.$type}`, value: MsgCreateDeployment.fromPartial({}) };

    await service.assertMayLease(7, [message]);

    expect(reservationRepository.findByWalletId).not.toHaveBeenCalled();
  });

  it("looks the reservation up by the signing wallet", async () => {
    const { service, reservation, reservationRepository } = setup();

    await service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)]);

    expect(reservationRepository.findByWalletId).toHaveBeenCalledWith(7);
  });

  function leaseMessageFor(provider: string): EncodeObject {
    return {
      typeUrl: `/${MsgCreateLease.$type}`,
      value: MsgCreateLease.fromPartial({ bidId: { owner: createAkashAddress(), dseq: 1, gseq: 1, oseq: 1, provider } })
    };
  }

  function setup(input: { reservation?: ReservationOutput } = { reservation: createReservation() }) {
    const reservation = input.reservation ?? createReservation();
    const reservationRepository = mock<ReservationRepository>({
      findByWalletId: vi.fn().mockResolvedValue(input.reservation)
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new ReservationProviderLockService(
      reservationRepository,
      vi.fn<CreateLogger>(() => logger)
    );

    return { service, reservation, reservationRepository, logger };
  }

  function createReservation(): ReservationOutput {
    return {
      id: faker.string.uuid(),
      organizationId: faker.string.uuid(),
      providerAddress: createAkashAddress(),
      gpuModel: "gpu-model",
      gpuCount: 8,
      startsAt: "2030-01-01",
      endsAt: "2030-12-31",
      monthlyFeeCents: 100,
      stripeSubscriptionId: null,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    };
  }
});
