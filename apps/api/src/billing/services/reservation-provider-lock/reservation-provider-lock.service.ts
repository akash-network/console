import type { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { DeploymentHttpService, isLeaseLive, LeaseHttpService } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { type ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

export const RESERVATION_PROVIDER_LOCKED_MESSAGE = "This wallet belongs to a reservation with another provider";
export const RESERVATION_OUTSIDE_TERM_MESSAGE = "This reservation's term doesn't include today";

const LEASE_PAGE_SIZE = 100;

type LeaseBidId = NonNullable<MsgCreateLease["bidId"]>;
type LeaseGroup = { owner: string; dseq: string; gseq: number };

export function reservationGpuLimitMessage(reserved: number, requested: number): string {
  return `This reservation holds ${reserved} GPUs and these leases would use ${requested}`;
}

@singleton()
export class ReservationProviderLockService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly leaseHttpService: LeaseHttpService,
    private readonly deploymentHttpService: DeploymentHttpService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: ReservationProviderLockService.name });
  }

  /**
   * A reservation prepays a number of GPUs on one provider for a term, so its wallet may only lease from that provider,
   * within the term, and up to that many GPUs at once.
   */
  async assertMayLease(walletId: number, messages: readonly EncodeObject[]): Promise<void> {
    const bidIds = leaseBidIdsOf(messages);
    if (!bidIds.length) return;

    const reservation = await this.reservationRepository.findByWalletId(walletId);
    if (!reservation) return;

    const reserved = this.#assertReservedProvider(reservation, walletId, bidIds);
    this.#assertWithinTerm(reservation, walletId);
    await this.#assertWithinGpuCount(reservation, walletId, reserved);
  }

  #assertReservedProvider(reservation: ReservationOutput, walletId: number, bidIds: (LeaseBidId | undefined)[]): LeaseBidId[] {
    const refusedIndex = bidIds.findIndex(bidId => bidId?.provider !== reservation.providerAddress);
    if (refusedIndex === -1) return bidIds as LeaseBidId[];
    const refused = bidIds[refusedIndex];

    this.logger.warn({
      event: "RESERVATION_PROVIDER_LOCKED",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId,
      provider: refused?.provider ?? ""
    });

    throw createError(403, RESERVATION_PROVIDER_LOCKED_MESSAGE);
  }

  /** The term's dates are whole days in UTC, both included. */
  #assertWithinTerm(reservation: ReservationOutput, walletId: number): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today >= reservation.startsAt && today <= reservation.endsAt) return;

    this.logger.warn({
      event: "RESERVATION_OUTSIDE_TERM",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId,
      startsAt: reservation.startsAt,
      endsAt: reservation.endsAt
    });

    throw createError(403, RESERVATION_OUTSIDE_TERM_MESSAGE);
  }

  /** Counts from the chain rather than the indexer, so a lease that landed seconds ago is already counted. */
  async #assertWithinGpuCount(reservation: ReservationOutput, walletId: number, bidIds: LeaseBidId[]): Promise<void> {
    const groupGpus = new Map<string, Promise<number>>();
    const gpusOf = (group: LeaseGroup) => {
      const key = `${group.owner}/${group.dseq}/${group.gseq}`;
      if (!groupGpus.has(key)) groupGpus.set(key, this.#gpusOfGroup(group));
      return groupGpus.get(key)!;
    };

    const live = await this.#liveLeaseGroups(bidIds[0].owner);
    const requested = bidIds.map(bidId => ({ owner: bidId.owner, dseq: bidId.dseq.toString(), gseq: bidId.gseq }));
    const counts = await Promise.all([...live, ...requested].map(gpusOf));
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (total <= reservation.gpuCount) return;

    this.logger.warn({
      event: "RESERVATION_GPU_LIMIT",
      organizationId: reservation.organizationId,
      reservationId: reservation.id,
      walletId,
      reserved: reservation.gpuCount,
      requested: total
    });

    throw createError(403, reservationGpuLimitMessage(reservation.gpuCount, total));
  }

  async #liveLeaseGroups(owner: string): Promise<LeaseGroup[]> {
    const groups: LeaseGroup[] = [];
    let key: string | undefined;

    do {
      const { leases, pagination } = await this.leaseHttpService.list({ owner, pagination: { limit: LEASE_PAGE_SIZE, key } });
      for (const { lease } of leases) {
        if (isLeaseLive(lease)) groups.push({ owner: lease.id.owner, dseq: lease.id.dseq, gseq: lease.id.gseq });
      }
      key = pagination.next_key ?? undefined;
    } while (key);

    return groups;
  }

  async #gpusOfGroup({ owner, dseq, gseq }: LeaseGroup): Promise<number> {
    const deployment = await this.deploymentHttpService.findByOwnerAndDseq(owner, dseq);
    if (!("groups" in deployment)) throw createError(403, `Referenced lease deployment not found: dseq=${dseq}`);

    const group = deployment.groups.find(candidate => candidate.id.gseq === gseq);
    if (!group) throw createError(403, `Referenced lease group not found: dseq=${dseq} gseq=${gseq}`);

    return group.group_spec.resources.reduce((sum, unit) => sum + Number(unit.resource.gpu?.units?.val ?? 0) * unit.count, 0);
  }
}

function leaseBidIdsOf(messages: readonly EncodeObject[]): (LeaseBidId | undefined)[] {
  return messages
    .filter((message): message is { typeUrl: string; value: MsgCreateLease } => message.typeUrl.endsWith(".MsgCreateLease"))
    .map(message => message.value.bidId);
}
