"use client";
import type { FC } from "react";
import { Alert, AlertDescription, AlertTitle } from "@akashnetwork/ui/components";

import type { UnavailableReservation } from "./ReservationDeployContext";
import { useUnavailableReservation } from "./ReservationDeployContext";
import { formatDay } from "./reservationFormat";

function describeWhy({ reason, startsAt }: UnavailableReservation): string {
  if (reason === "denied") return "Only owners, admins and billing members can see the team's reservations.";
  if (reason === "failed") return "The team's reservations couldn't be loaded.";
  if (reason === "upcoming" && startsAt) return `The reservation in the link starts ${formatDay(startsAt)}; until then, deployments run on the open market.`;
  return "The reservation in the link wasn't found among the team's active reservations.";
}

/** Warns when the URL names a reservation the deploy can't use, since the deploy then bids on the open market and pays a normal deposit. */
export const ReservationUnavailableNotice: FC<{ className?: string }> = ({ className }) => {
  const unavailable = useUnavailableReservation();
  if (!unavailable) return null;

  return (
    <Alert variant="warning" className={className}>
      <AlertTitle>This deployment won't run on the reservation and will be paid as a normal deployment.</AlertTitle>
      <AlertDescription>{describeWhy(unavailable)}</AlertDescription>
    </Alert>
  );
};
