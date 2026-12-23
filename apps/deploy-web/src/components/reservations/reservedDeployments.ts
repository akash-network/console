import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { isLeaseLive } from "@src/utils/leaseUtils";
import { providerDisplayName } from "@src/utils/providerUtils";
import { hasEnded } from "./reservationFormat";

type ReservationLease = Pick<LeaseDto, "provider" | "state" | "gpuAmount" | "detectedGpus" | "offeredGpus">;

type LeaseGpu = { model: string | null; displayName: string; count: number };

export function isReservationActive(reservation: Pick<TeamReservation, "startsAt" | "endsAt">, now: Date): boolean {
  return new Date(reservation.startsAt).getTime() <= now.getTime() && !hasEnded(reservation.endsAt, now);
}

type ReservationScope = Pick<TeamReservation, "providerAddress" | "gpuModel">;

/** The live GPUs of the reservation's model on its provider; a lease whose cards the console hasn't recorded counts none. */
export function reservedGpuCount(reservation: ReservationScope, leases: ReservationLease[]): number {
  return leases
    .filter(lease => isLeaseLive(lease) && lease.provider === reservation.providerAddress)
    .reduce((sum, lease) => sum + reservedGpusOf(reservation, lease), 0);
}

function reservedGpusOf(reservation: ReservationScope, lease: ReservationLease): number {
  const model = reservation.gpuModel.trim().toLowerCase();
  return recordedGpusOf(lease)
    .filter(gpu => gpu.model?.toLowerCase() === model || gpu.displayName.toLowerCase() === model)
    .reduce((sum, gpu) => sum + gpu.count, 0);
}

/** The probe's reading when it accounts for every GPU the lease holds, else the provider's offer when that does. */
function recordedGpusOf(lease: ReservationLease): LeaseGpu[] {
  const detected: LeaseGpu[] = Array.isArray(lease.detectedGpus?.services) ? lease.detectedGpus.services.flatMap(service => service.gpus) : [];
  const offered: LeaseGpu[] = Array.isArray(lease.offeredGpus?.gpus) ? lease.offeredGpus.gpus : [];
  return [detected, offered].find(gpus => gpus.reduce((sum, gpu) => sum + gpu.count, 0) === lease.gpuAmount) ?? [];
}

/** A live GPU lease on a reserved provider with no recorded GPUs may hold reserved capacity, so how the reservations are shared can't be told. */
export function hasUnrecordedReservedGpus(activeReservations: Pick<TeamReservation, "providerAddress">[], deployments: AllocatedDeployment[]): boolean {
  const providers = new Set(activeReservations.map(reservation => reservation.providerAddress));
  return deployments.some(deployment =>
    deployment.leases.some(lease => isLeaseLive(lease) && providers.has(lease.provider) && (lease.gpuAmount ?? 0) > 0 && recordedGpusOf(lease).length === 0)
  );
}

export type ReservedDeployment = { reservation: TeamReservation; gpuCount: number };

export type AllocatedDeployment = { dseq: string; leases: ReservationLease[] };

/**
 * A stand-in until deployments carry their reservation: the oldest deployments first, each takes its live GPUs on a reserved provider
 * of the reserved model from the first active reservation there with room for all of them. A deployment that runs no such GPU there, has a
 * live lease on any other provider or a GPU of another model, or fits nowhere, pays from escrow.
 */
export function allocateReservations(activeReservations: TeamReservation[], deployments: AllocatedDeployment[]): Map<string, ReservedDeployment> {
  const free = new Map(activeReservations.map(reservation => [reservation.id, reservation.gpuCount]));
  const allocation = new Map<string, ReservedDeployment>();

  for (const deployment of [...deployments].sort(byDseq)) {
    for (const reservation of activeReservations) {
      const gpuCount = reservedGpuCount(reservation, deployment.leases);
      const room = free.get(reservation.id) ?? 0;
      if (gpuCount > 0 && gpuCount <= room && runsOnlyOn(reservation, deployment.leases)) {
        free.set(reservation.id, room - gpuCount);
        allocation.set(deployment.dseq, { reservation, gpuCount });
        break;
      }
    }
  }

  return allocation;
}

/** Every live lease runs on the reservation's provider and every GPU it holds is the reserved model: anything else still draws from escrow. */
function runsOnlyOn(reservation: ReservationScope, leases: ReservationLease[]): boolean {
  return leases
    .filter(lease => isLeaseLive(lease))
    .every(lease => lease.provider === reservation.providerAddress && reservedGpusOf(reservation, lease) === (lease.gpuAmount ?? 0));
}

/** Dseqs are block heights written without leading zeros, so the shorter one is older. */
function byDseq(a: AllocatedDeployment, b: AllocatedDeployment): number {
  return a.dseq.length - b.dseq.length || a.dseq.localeCompare(b.dseq);
}

export function freeGpuCount(reservation: Pick<TeamReservation, "id" | "gpuCount">, allocation: Map<string, ReservedDeployment>): number {
  const inUse = [...allocation.values()]
    .filter(allocated => allocated.reservation.id === reservation.id)
    .reduce((sum, allocated) => sum + allocated.gpuCount, 0);
  return reservation.gpuCount - inUse;
}

export function reservationProviderName(providers: Pick<ApiProviderList, "owner" | "hostUri">[] | undefined, providerAddress: string): string {
  const hostUri = providers?.find(provider => provider.owner === providerAddress)?.hostUri;
  return providerDisplayName({ owner: providerAddress, hostUri });
}
