import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { RESERVATION_PROVIDER_LOCKED_MESSAGE, ReservationProviderLockService } from "./reservation-provider-lock.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedReservation } from "@test/seeders/db/reservation.seeder";

describe(ReservationProviderLockService.name, () => {
  it("refuses a lease from a reservation's wallet to another provider", async () => {
    const { service, reservationWallet } = await setup();

    await expect(service.assertMayLease(reservationWallet.id, [leaseMessageFor(createAkashAddress())])).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_PROVIDER_LOCKED_MESSAGE
    });
  });

  it("lets a reservation's wallet lease from the reserved provider", async () => {
    const { service, reservation, reservationWallet } = await setup();

    await expect(service.assertMayLease(reservationWallet.id, [leaseMessageFor(reservation.providerAddress)])).resolves.toBeUndefined();
  });

  it("leaves the team's on-demand wallet free to lease from any provider", async () => {
    const { service, onDemandWallet } = await setup();

    await expect(service.assertMayLease(onDemandWallet.id, [leaseMessageFor(createAkashAddress())])).resolves.toBeUndefined();
  });

  function leaseMessageFor(provider: string): EncodeObject {
    return {
      typeUrl: `/${MsgCreateLease.$type}`,
      value: MsgCreateLease.fromPartial({ bidId: { owner: createAkashAddress(), dseq: 1, gseq: 1, oseq: 1, provider } })
    };
  }

  async function setup() {
    const userWalletRepository = container.resolve(UserWalletRepository);
    const { organization, user: owner } = await seedOrganizationWithOwner();
    const reservation = await seedReservation({ organizationId: organization.id });
    const { wallet: onDemandWallet } = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: owner.id });
    const { wallet: reservationWallet } = await userWalletRepository.getOrCreateForReservation({
      reservationId: reservation.id,
      organizationId: organization.id
    });

    return { service: container.resolve(ReservationProviderLockService), reservation, onDemandWallet, reservationWallet };
  }
});
