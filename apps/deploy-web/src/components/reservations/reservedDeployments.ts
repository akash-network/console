import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { isLeaseLive } from "@src/utils/leaseUtils";
import { providerDisplayName } from "@src/utils/providerUtils";
import { hasEnded } from "./reservationFormat";

type ReservationLease = Pick<LeaseDto, "provider" | "state" | "gpuAmount">;

export function isReservationActive(reservation: Pick<TeamReservation, "startsAt" | "endsAt">, now: Date): boolean {
  return new Date(reservation.startsAt).getTime() <= now.getTime() && !hasEnded(reservation.endsAt, now);
}

export function reservedGpuCount(reservation: Pick<TeamReservation, "providerAddress">, leases: ReservationLease[]): number {
  return leases.filter(lease => isLeaseLive(lease) && lease.provider === reservation.providerAddress).reduce((sum, lease) => sum + (lease.gpuAmount ?? 0), 0);
}

export type ReservedDeployment = { reservation: TeamReservation; gpuCount: number };

export type AllocatedDeployment = { dseq: string; leases: ReservationLease[] };

/**
 * A stand-in until deployments carry their reservation: the oldest deployments first, each takes its live GPUs on a reserved provider
 * from the first active reservation there with room for all of them. A deployment that runs no GPU there, has a live lease on any other provider,
 * or fits nowhere, pays from escrow.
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

function runsOnlyOn(reservation: Pick<TeamReservation, "providerAddress">, leases: ReservationLease[]): boolean {
  return leases.filter(lease => isLeaseLive(lease)).every(lease => lease.provider === reservation.providerAddress);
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
