import { MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import type { DeploymentHttpService, DeploymentInfo, LeaseHttpService, RestAkashLeaseListResponse } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import {
  RESERVATION_OUTSIDE_TERM_MESSAGE,
  RESERVATION_PROVIDER_LOCKED_MESSAGE,
  reservationGpuLimitMessage,
  ReservationProviderLockService
} from "./reservation-provider-lock.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ReservationProviderLockService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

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

  it("lets a reservation's wallet lease on the first and the last day of its term", async () => {
    const { service, reservation } = setup({ now: "2030-01-01T00:00:00.000Z" });
    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)])).resolves.toBeUndefined();

    vi.setSystemTime(new Date("2030-12-31T23:59:59.000Z"));
    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)])).resolves.toBeUndefined();
  });

  it("refuses a lease before the term starts and logs the term", async () => {
    const { service, reservation, logger } = setup({ now: "2029-12-31T23:59:59.000Z" });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)])).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_OUTSIDE_TERM_MESSAGE
    });
    expect(logger.warn).toHaveBeenCalledWith({
      event: "RESERVATION_OUTSIDE_TERM",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId: 7,
      startsAt: "2030-01-01",
      endsAt: "2030-12-31"
    });
  });

  it("refuses a lease from the day after the term ends", async () => {
    const { service, reservation } = setup({ now: "2031-01-01T00:00:00.000Z" });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress)])).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_OUTSIDE_TERM_MESSAGE
    });
  });

  it("lets the wallet lease up to the reserved GPUs, counting the live leases' groups and the new ones", async () => {
    const { service, reservation } = setup({
      liveLeases: [{ dseq: "10", gseq: 1 }],
      deployments: { "10": [{ gseq: 1, gpus: 6 }], "20": [{ gseq: 1, gpus: 2 }] }
    });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20 })])).resolves.toBeUndefined();
  });

  it("refuses a lease that would go past the reserved GPUs, says by how many and logs it", async () => {
    const { service, reservation, logger } = setup({
      liveLeases: [{ dseq: "10", gseq: 1 }],
      deployments: { "10": [{ gseq: 1, gpus: 6 }], "20": [{ gseq: 1, gpus: 3 }] }
    });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20 })])).rejects.toMatchObject({
      status: 403,
      message: reservationGpuLimitMessage(8, 9)
    });
    expect(logger.warn).toHaveBeenCalledWith({
      event: "RESERVATION_GPU_LIMIT",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId: 7,
      reserved: 8,
      requested: 9
    });
    expect(reservationGpuLimitMessage(8, 9)).toBe("This reservation holds 8 GPUs and these leases would use 9");
  });

  it("counts each resource's GPUs times its count, across every resource of the group", async () => {
    const { service, reservation } = setup({
      deployments: {
        "20": [
          { gseq: 1, gpus: 2, count: 3 },
          { gseq: 1, gpus: 1, count: 3 }
        ]
      }
    });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20 })])).rejects.toMatchObject({
      message: reservationGpuLimitMessage(8, 9)
    });
  });

  it("counts only the leased group of a deployment, and only leases still live", async () => {
    const { service, reservation } = setup({
      liveLeases: [
        { dseq: "10", gseq: 2 },
        { dseq: "11", gseq: 1, state: "closed" },
        { dseq: "12", gseq: 1, state: "reclaiming" }
      ],
      deployments: {
        "10": [
          { gseq: 1, gpus: 8 },
          { gseq: 2, gpus: 1 }
        ],
        "11": [{ gseq: 1, gpus: 8 }],
        "12": [{ gseq: 1, gpus: 1 }],
        "20": [{ gseq: 1, gpus: 7 }]
      }
    });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20 })])).rejects.toMatchObject({
      message: reservationGpuLimitMessage(8, 9)
    });
  });

  it("adds up every lease in the batch and reads each group once", async () => {
    const { service, reservation, deploymentHttpService } = setup({ deployments: { "20": [{ gseq: 1, gpus: 4 }] } });

    await expect(
      service.assertMayLease(7, [
        leaseMessageFor(reservation.providerAddress, { dseq: 20 }),
        leaseMessageFor(reservation.providerAddress, { dseq: 20 }),
        leaseMessageFor(reservation.providerAddress, { dseq: 20 })
      ])
    ).rejects.toMatchObject({ message: reservationGpuLimitMessage(8, 12) });
    expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledTimes(1);
  });

  it("reads every page of the wallet's leases", async () => {
    const { service, reservation, leaseHttpService } = setup({
      liveLeases: [
        { dseq: "10", gseq: 1 },
        { dseq: "11", gseq: 1 }
      ],
      leasePageSize: 1,
      deployments: { "10": [{ gseq: 1, gpus: 4 }], "11": [{ gseq: 1, gpus: 4 }], "20": [{ gseq: 1, gpus: 1 }] }
    });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20 })])).rejects.toMatchObject({
      message: reservationGpuLimitMessage(8, 9)
    });
    expect(leaseHttpService.list).toHaveBeenCalledTimes(2);
    expect(leaseHttpService.list).toHaveBeenNthCalledWith(1, { owner: OWNER, pagination: { limit: 100, key: undefined } });
    expect(leaseHttpService.list).toHaveBeenNthCalledWith(2, { owner: OWNER, pagination: { limit: 100, key: "page-2" } });
  });

  it("refuses a lease whose deployment or group isn't on chain", async () => {
    const { service, reservation } = setup({ deployments: { "20": [{ gseq: 1, gpus: 1 }] } });

    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 21 })])).rejects.toMatchObject({
      status: 403,
      message: "Referenced lease deployment not found: dseq=21"
    });
    await expect(service.assertMayLease(7, [leaseMessageFor(reservation.providerAddress, { dseq: 20, gseq: 2 })])).rejects.toMatchObject({
      status: 403,
      message: "Referenced lease group not found: dseq=20 gseq=2"
    });
  });

  it("reads nothing from the chain for an on-demand wallet or a lease from another provider", async () => {
    const onDemand = setup({ reservation: undefined });
    await onDemand.service.assertMayLease(7, [leaseMessageFor(createAkashAddress())]);
    expect(onDemand.leaseHttpService.list).not.toHaveBeenCalled();

    const locked = setup();
    await expect(locked.service.assertMayLease(7, [leaseMessageFor(createAkashAddress())])).rejects.toMatchObject({ status: 403 });
    expect(locked.leaseHttpService.list).not.toHaveBeenCalled();
  });

  function leaseMessageFor(provider: string, { dseq = 20, gseq = 1 }: { dseq?: number; gseq?: number } = {}): EncodeObject {
    return {
      typeUrl: `/${MsgCreateLease.$type}`,
      value: MsgCreateLease.fromPartial({ bidId: { owner: OWNER, dseq, gseq, oseq: 1, provider } })
    };
  }

  function setup(
    input: {
      reservation?: ReservationOutput;
      now?: string;
      liveLeases?: { dseq: string; gseq: number; state?: string }[];
      leasePageSize?: number;
      deployments?: Record<string, { gseq: number; gpus: number; count?: number }[]>;
    } = { reservation: createReservation() }
  ) {
    vi.useFakeTimers({ now: new Date(input.now ?? "2030-06-01T12:00:00.000Z"), toFake: ["Date"] });
    const reservation = "reservation" in input ? input.reservation : createReservation();
    const reservationRepository = mock<ReservationRepository>({
      findByWalletId: vi.fn().mockResolvedValue(reservation)
    });
    const leases = (input.liveLeases ?? []).map(({ dseq, gseq, state = "active" }) => ({
      lease: { id: { owner: OWNER, dseq, gseq, oseq: 1, provider: reservation?.providerAddress ?? "" }, state }
    }));
    const pageSize = input.leasePageSize ?? leases.length;
    const leaseHttpService = mock<LeaseHttpService>({
      list: vi.fn(async ({ pagination }) => {
        const start = pagination?.key ? Number(pagination.key.replace("page-", "")) - 1 : 0;
        const page = leases.slice(start * Math.max(pageSize, 1), (start + 1) * Math.max(pageSize, 1));
        const hasMore = (start + 1) * pageSize < leases.length;
        return {
          leases: page,
          pagination: { next_key: hasMore ? `page-${start + 2}` : null, total: String(leases.length) }
        } as unknown as RestAkashLeaseListResponse;
      })
    });
    const deploymentHttpService = mock<DeploymentHttpService>({
      findByOwnerAndDseq: vi.fn(async (owner: string, dseq: string) => {
        const groups = (input.deployments ?? { "20": [{ gseq: 1, gpus: 1 }] })[dseq];
        if (!groups) return { code: 5, message: "not found", details: [] };
        const byGseq = new Map<number, { gpus: number; count?: number }[]>();
        for (const group of groups) byGseq.set(group.gseq, [...(byGseq.get(group.gseq) ?? []), group]);
        return {
          groups: [...byGseq.entries()].map(([gseq, resources]) => ({
            id: { owner, dseq, gseq },
            group_spec: { resources: resources.map(({ gpus, count = 1 }) => ({ resource: { gpu: { units: { val: String(gpus) } } }, count })) }
          }))
        } as unknown as DeploymentInfo;
      })
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new ReservationProviderLockService(
      reservationRepository,
      leaseHttpService,
      deploymentHttpService,
      vi.fn<CreateLogger>(() => logger)
    );

    return { service, reservation: reservation!, reservationRepository, leaseHttpService, deploymentHttpService, logger };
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

const OWNER = createAkashAddress();
