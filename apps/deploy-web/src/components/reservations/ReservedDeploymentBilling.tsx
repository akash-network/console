"use client";
import type { FC } from "react";
import Link from "next/link";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto } from "@src/types/deployment";
import { UrlService } from "@src/utils/urlUtils";
import { formatDay } from "./reservationFormat";
import { describeGpus, reservedGpuCount } from "./reservedDeployments";

type Props = { reservation: TeamReservation; leases: LeaseDto[]; hasRuntimeLimit: boolean };

export const ReservedDeploymentBilling: FC<Props> = ({ reservation, leases, hasRuntimeLimit }) => (
  <div className="rounded-xl border bg-card p-6">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="font-medium">Included in your reservation</div>
        <p className="text-sm text-muted-foreground">
          Runs on {reservedGpuCount(reservation, leases)} of the {describeGpus(reservation.gpuCount, reservation.gpuModel)} reserved for your team. Nothing is
          drawn from a balance.
        </p>
      </div>
      <Link href={UrlService.reservation(reservation.id)} className="whitespace-nowrap text-sm underline-offset-4 hover:underline">
        View reservation
      </Link>
    </div>

    {!hasRuntimeLimit && (
      <div className="mt-6 space-y-1 border-t pt-6">
        <div className="font-medium">Runtime limit</div>
        <p className="text-sm text-muted-foreground">None. It keeps running until you close it or the reservation ends on {formatDay(reservation.endsAt)}.</p>
      </div>
    )}
  </div>
);
