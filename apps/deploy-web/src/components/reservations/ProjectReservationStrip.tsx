"use client";
import type { FC } from "react";
import { Badge } from "@akashnetwork/ui/components";
import { Server } from "lucide-react";
import Link from "next/link";

import type { ListedDeploymentDto } from "@src/types/deployment";
import { UrlService } from "@src/utils/urlUtils";
import { describeHardware } from "./reservationFormat";
import { allocateReservations, freeGpuCount } from "./reservedDeployments";
import { useActiveReservations } from "./useReservedDeployments";

export const DEPENDENCIES = { useActiveReservations };

type Props = { deployments: ListedDeploymentDto[]; dependencies?: typeof DEPENDENCIES };

/** Free GPUs are a preview: they subtract only the deployments this page has loaded, each counted against one reservation of its provider. */
export const ProjectReservationStrip: FC<Props> = ({ deployments, dependencies: d = DEPENDENCIES }) => {
  const reservations = d.useActiveReservations();
  if (!reservations.length) return null;

  const allocation = allocateReservations(
    reservations,
    deployments.map(deployment => ({ dseq: deployment.dseq, leases: deployment.leases ?? [] }))
  );

  return (
    <div className="mb-4 space-y-2">
      {reservations.map(reservation => (
        <div key={reservation.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm">
          <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md bg-foreground text-background">
            <Server className="h-3.5 w-3.5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="font-semibold">{describeHardware(reservation)}</span>{" "}
            <span className="text-muted-foreground">
              · {freeGpuCount(reservation, allocation)} of {reservation.gpuCount} GPUs free now
            </span>
          </span>
          <Badge variant="outline">Preview data</Badge>
          <Link href={UrlService.reservation(reservation.id)} className="text-[13px] underline-offset-4 hover:underline">
            View reservation
          </Link>
        </div>
      ))}
    </div>
  );
};
