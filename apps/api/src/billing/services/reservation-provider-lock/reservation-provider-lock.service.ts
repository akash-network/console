import type { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { DeploymentHttpService, LeaseHttpService, LIVE_LEASE_STATES } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import createError, { isHttpError } from "http-errors";
import { inject, singleton } from "tsyringe";

import { type ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

export const RESERVATION_PROVIDER_LOCKED_MESSAGE = "This wallet belongs to a reservation with another provider";
export const RESERVATION_OUTSIDE_TERM_MESSAGE = "This reservation's term doesn't include today";
export const RESERVATION_GPU_COUNT_UNAVAILABLE_MESSAGE =
  "This reservation's GPUs in use couldn't be counted on chain, so nothing was leased. Try again shortly";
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

  /**
   * Every count comes from the chain, not the indexer that trails it by about a block, so two batches broadcast back to back
   * can't both pass. When the chain can't answer, nothing is leased.
   */
  async #assertWithinGpuCount(reservation: ReservationOutput, walletId: number, bidIds: LeaseBidId[]): Promise<void> {
    const groupGpus = new Map<string, Promise<number>>();
    const gpusOf = (group: LeaseGroup) => {
      const key = `${group.owner}/${group.dseq}/${group.gseq}`;
      if (!groupGpus.has(key)) groupGpus.set(key, this.#gpusOfGroup(group));
      return groupGpus.get(key)!;
    };

    const requested = bidIds.map(bidId => ({ owner: bidId.owner, dseq: bidId.dseq.toString(), gseq: bidId.gseq }));
    const total = await this.#countOrRefuse(reservation, walletId, async () => {
      const [live, ...counts] = await Promise.all([this.#liveGpusOnChain(bidIds[0].owner, gpusOf), ...requested.map(gpusOf)]);
      return counts.reduce((sum, count) => sum + count, live);
    });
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

  async #countOrRefuse(reservation: ReservationOutput, walletId: number, count: () => Promise<number>): Promise<number> {
    try {
      return await count();
    } catch (error) {
      if (isHttpError(error)) throw error;

      this.logger.error({
        event: "RESERVATION_GPU_COUNT_UNAVAILABLE",
        organizationId: reservation.organizationId,
        reservationId: reservation.id,
        walletId,
        error
      });
      throw createError(503, RESERVATION_GPU_COUNT_UNAVAILABLE_MESSAGE);
    }
  }

  /**
   * A lease that turns from active to reclaiming between the two reads shows up in both, so each lease counts once. A live lease
   * whose deployment the chain can't describe is the chain failing to answer, not a bad request, so it refuses with the logged 503.
   */
  async #liveGpusOnChain(owner: string, gpusOf: (group: LeaseGroup) => Promise<number>): Promise<number> {
    const counted = new Set<string>();
    let total = 0;

    for (const state of LIVE_LEASE_STATES) {
      let key: string | undefined;
      do {
        const page = await this.leaseHttpService.list({ owner, state, pagination: { limit: LEASE_PAGE_SIZE, key } });
        const unseen = page.leases.map(({ lease }) => lease.id).filter(id => !counted.has(leaseKeyOf(id)));
        unseen.forEach(id => counted.add(leaseKeyOf(id)));
        const counts = await Promise.all(unseen.map(id => this.#liveGpusOf(gpusOf, { owner, dseq: id.dseq, gseq: id.gseq })));
        total = counts.reduce((sum, gpus) => sum + gpus, total);
        key = page.pagination.next_key ?? undefined;
      } while (key);
    }

    return total;
  }

  async #liveGpusOf(gpusOf: (group: LeaseGroup) => Promise<number>, group: LeaseGroup): Promise<number> {
    try {
      return await gpusOf(group);
    } catch (error) {
      throw new Error(`The chain can't describe live lease dseq=${group.dseq} gseq=${group.gseq}`, { cause: error });
    }
  }

  async #gpusOfGroup({ owner, dseq, gseq }: LeaseGroup): Promise<number> {
    const deployment = await this.deploymentHttpService.findByOwnerAndDseq(owner, dseq);
    if (!("groups" in deployment)) throw createError(403, `Referenced lease deployment not found: dseq=${dseq}`);

    const group = deployment.groups.find(candidate => candidate.id.gseq === gseq);
    if (!group) throw createError(403, `Referenced lease group not found: dseq=${dseq} gseq=${gseq}`);

    return group.group_spec.resources.reduce((sum, unit) => sum + Number(unit.resource.gpu.units.val) * unit.count, 0);
  }
}

function leaseKeyOf(id: { dseq: string; gseq: number; oseq: number; provider: string }): string {
  return `${id.dseq}/${id.gseq}/${id.oseq}/${id.provider}`;
}

function leaseBidIdsOf(messages: readonly EncodeObject[]): (LeaseBidId | undefined)[] {
  return messages
    .filter((message): message is { typeUrl: string; value: MsgCreateLease } => message.typeUrl.endsWith(".MsgCreateLease"))
    .map(message => message.value.bidId);
}
