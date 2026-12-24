import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import type { DeploymentHttpService, DeploymentInfo, LeaseHttpService, RestAkashLeaseListResponse } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { RESERVATION_OUTSIDE_TERM_MESSAGE, RESERVATION_PROVIDER_LOCKED_MESSAGE, ReservationProviderLockService } from "./reservation-provider-lock.service";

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

  it("refuses a lease once the reservation's term has ended", async () => {
    const { service, reservation, reservationWallet } = await setup({ startsAt: daysFromToday(-60), endsAt: daysFromToday(-1) });

    await expect(service.assertMayLease(reservationWallet.id, [leaseMessageFor(reservation.providerAddress)])).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_OUTSIDE_TERM_MESSAGE
    });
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

  function daysFromToday(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  }

  async function setup(term: { startsAt?: string; endsAt?: string } = {}) {
    const userWalletRepository = container.resolve(UserWalletRepository);
    const { organization, user: owner } = await seedOrganizationWithOwner();
    const reservation = await seedReservation({
      organizationId: organization.id,
      startsAt: term.startsAt ?? daysFromToday(-1),
      endsAt: term.endsAt ?? daysFromToday(30)
    });
    const { wallet: onDemandWallet } = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: owner.id });
    const { wallet: reservationWallet } = await userWalletRepository.getOrCreateForReservation({
      reservationId: reservation.id,
      organizationId: organization.id
    });

    const leaseHttpService = mock<LeaseHttpService>({
      list: vi.fn().mockResolvedValue({ leases: [], pagination: { next_key: null, total: "0" } } as unknown as RestAkashLeaseListResponse)
    });
    const deploymentHttpService = mock<DeploymentHttpService>({
      findByOwnerAndDseq: vi.fn(
        async (owner: string, dseq: string) =>
          ({
            groups: [{ id: { owner, dseq, gseq: 1 }, group_spec: { resources: [{ resource: { gpu: { units: { val: "1" } } }, count: 1 }] } }]
          }) as unknown as DeploymentInfo
      )
    });
    const service = new ReservationProviderLockService(
      container.resolve(ReservationRepository),
      leaseHttpService,
      deploymentHttpService,
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return { service, reservation, onDemandWallet, reservationWallet };
  }
});
