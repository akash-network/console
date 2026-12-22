import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { isLeaseLive } from "@src/utils/leaseUtils";
import { getProviderNameFromUri } from "@src/utils/providerUtils";
import { hasEnded } from "./reservationFormat";

type ReservationLease = Pick<LeaseDto, "provider" | "state" | "gpuAmount">;

export function isReservationActive(reservation: Pick<TeamReservation, "startsAt" | "endsAt">, now: Date): boolean {
  return new Date(reservation.startsAt).getTime() <= now.getTime() && !hasEnded(reservation.endsAt, now);
}

/** A stand-in until deployments carry their reservation: a live lease on an active reservation's provider puts it on that reservation. */
export function reservationOfDeployment(reservations: TeamReservation[], leases: ReservationLease[], now: Date): TeamReservation | undefined {
  return reservations.find(
    reservation => isReservationActive(reservation, now) && leases.some(lease => isLeaseLive(lease) && lease.provider === reservation.providerAddress)
  );
}

export function reservedGpuCount(reservation: Pick<TeamReservation, "providerAddress">, leases: ReservationLease[]): number {
  return leases.filter(lease => isLeaseLive(lease) && lease.provider === reservation.providerAddress).reduce((sum, lease) => sum + (lease.gpuAmount ?? 0), 0);
}

export function freeGpuCount(reservation: Pick<TeamReservation, "providerAddress" | "gpuCount">, leasesByDeployment: ReservationLease[][]): number {
  const inUse = leasesByDeployment.reduce((sum, leases) => sum + reservedGpuCount(reservation, leases), 0);
  return Math.max(0, reservation.gpuCount - inUse);
}

export function describeGpus(count: number, gpuModel: string): string {
  return `${count} ${gpuModel}${count === 1 ? "" : "s"}`;
}

export function reservationProviderName(providers: Pick<ApiProviderList, "owner" | "hostUri">[] | undefined, providerAddress: string): string {
  const hostUri = providers?.find(provider => provider.owner === providerAddress)?.hostUri;
  return hostUri ? getProviderNameFromUri(hostUri) : providerAddress;
}
