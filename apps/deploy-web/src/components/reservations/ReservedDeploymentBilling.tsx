"use client";
import type { FC } from "react";
import { Badge } from "@akashnetwork/ui/components";
import Link from "next/link";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { UrlService } from "@src/utils/urlUtils";
import { formatDay } from "./reservationFormat";
import { describeGpus } from "./reservedDeployments";

/** `runtimeLimitHours` is null when the deployment has no limit, and undefined until its settings load. */
type Props = { reservation: TeamReservation; gpuCount: number; runtimeLimitHours: number | null | undefined };

/** Preview data: a deployment counts as on the reservation when its live GPUs on the provider fit in it, until deployments carry their reservation. */
export const ReservedDeploymentBilling: FC<Props> = ({ reservation, gpuCount, runtimeLimitHours }) => (
  <div className="rounded-xl border bg-card p-6">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">Included in your reservation</span>
          <Badge variant="outline">Preview data</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Runs on {gpuCount} of the {describeGpus(reservation.gpuCount, reservation.gpuModel)} reserved for your team. Nothing is drawn from a balance.
        </p>
      </div>
      <Link href={UrlService.reservation(reservation.id)} className="whitespace-nowrap text-sm underline-offset-4 hover:underline">
        View reservation
      </Link>
    </div>

    {runtimeLimitHours === null && (
      <div className="mt-6 space-y-1 border-t pt-6">
        <div className="font-medium">Runtime limit</div>
        <p className="text-sm text-muted-foreground">None. It keeps running until you close it or the reservation ends on {formatDay(reservation.endsAt)}.</p>
      </div>
    )}
  </div>
);
