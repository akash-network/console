"use client";
import type { FC } from "react";
import { Badge, Button, Card, Skeleton } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { SettingsLayout } from "@src/components/layout/SettingsLayout/SettingsLayout";
import { canViewBillingAndUsage } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import { UrlService } from "@src/utils/urlUtils";
import { describeHardware, formatCents, formatDay, hasEnded, hasStarted, timeLeft, useNow } from "./reservationFormat";

export const DEPENDENCIES = { Layout, SettingsLayout, useFlag, useTeamReservationsQuery, useNow, useSelectedReservationId, useActiveOrganization };

type Props = { dependencies?: typeof DEPENDENCIES };

export const ReservationPage: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const { data: reservations, isLoading, isError } = d.useTeamReservationsQuery();
  const selectedId = d.useSelectedReservationId();
  const { activeOrganization } = d.useActiveOrganization();
  const now = d.useNow();
  const reservation = reservations?.find(({ id }) => id === selectedId) ?? reservations?.[0];
  const hasReservation = isEnabled && !!reservation;
  /** The API answers the reservations list only to roles with billing access, so the query never asks for anyone else. */
  const isHiddenFromRole = isEnabled && !!activeOrganization && !canViewBillingAndUsage(activeOrganization.role);

  return (
    <d.Layout disableContainer containerClassName="flex h-full flex-col justify-between">
      <NextSeo title="Reservation" />
      <d.SettingsLayout
        title="Reservation"
        description={hasReservation ? describeHold(reservation, activeOrganization?.name) : "GPUs held for your team on a provider, paid by the month."}
        headerActions={
          hasReservation && (
            <div className="flex flex-wrap items-center gap-2">
              {!hasEnded(reservation.endsAt, now) && (
                <Button asChild size="sm" variant="outline">
                  <Link href={UrlService.newGpuRequestForReservation(reservation.id)}>Request more capacity</Link>
                </Button>
              )}
              <Button asChild size="sm">
                <Link href={UrlService.newDeployment({ reservation: reservation.id })}>New deployment</Link>
              </Button>
            </div>
          )
        }
      >
        {isHiddenFromRole ? (
          <p className="text-sm text-muted-foreground">{"Ask a team owner or a billing member to see this team's reservation."}</p>
        ) : !isEnabled || (!isLoading && !isError && !reservations?.length) ? (
          <p className="text-sm text-muted-foreground">This team has no reservation.</p>
        ) : isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : isError ? (
          <p className="text-sm text-muted-foreground">{"Couldn't load your reservation. Refresh the page to try again."}</p>
        ) : (
          <>
            {reservations!.length > 1 && <ReservationPicker reservations={reservations!} selectedId={reservation!.id} />}
            <ReservationDetail reservation={reservation!} now={now} />
          </>
        )}
      </d.SettingsLayout>
    </d.Layout>
  );
};

function describeHold(reservation: TeamReservation, teamName: string | undefined): string {
  const holder = teamName ?? "your team";
  return `${reservation.gpuCount} ${reservation.gpuModel} GPUs held for ${holder} until ${formatDay(reservation.endsAt)}. Each month is invoiced to the team.`;
}

function ReservationPicker({ reservations, selectedId }: { reservations: TeamReservation[]; selectedId: string }) {
  return (
    <nav aria-label="Reservations" className="flex flex-wrap gap-2">
      {reservations.map(reservation => (
        <Link
          key={reservation.id}
          href={UrlService.reservation(reservation.id)}
          aria-current={reservation.id === selectedId ? "page" : undefined}
          className={cn(
            "rounded-md border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted",
            reservation.id === selectedId && "border-foreground text-foreground"
          )}
        >
          {describeHardware(reservation)} · until {formatDay(reservation.endsAt)}
        </Link>
      ))}
    </nav>
  );
}

function ReservationDetail({ reservation, now }: { reservation: TeamReservation; now: Date }) {
  const stats = [
    { label: "Reserved", value: `${reservation.gpuCount} GPUs` },
    { label: "Monthly fee", value: formatCents(reservation.monthlyFeeCents) },
    { label: "Term", value: `${formatDay(reservation.startsAt)} – ${formatDay(reservation.endsAt)}` },
    { label: "Time left", value: timeLeft(reservation.endsAt, now) }
  ];

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(stat => (
          <Card key={stat.label} className="flex flex-col gap-1 rounded-xl p-5 shadow-none">
            <span className="text-sm text-muted-foreground">{stat.label}</span>
            <span className="text-xl font-semibold">{stat.value}</span>
          </Card>
        ))}
      </div>
      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.08em] text-muted-foreground">Your hardware</h2>
        <Card className="flex items-start justify-between gap-4 rounded-xl p-5 shadow-none">
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-[15px] font-semibold">{describeHardware(reservation)}</h3>
            <Link
              href={UrlService.providerDetail(reservation.providerAddress)}
              className="break-all font-mono text-[13px] text-muted-foreground hover:underline"
            >
              {reservation.providerAddress}
            </Link>
          </div>
          <ReservationStatus reservation={reservation} now={now} />
        </Card>
      </section>
    </>
  );
}

function ReservationStatus({ reservation, now }: { reservation: TeamReservation; now: Date }) {
  if (hasEnded(reservation.endsAt, now)) {
    return (
      <Badge variant="secondary" className="shrink-0">
        Ended
      </Badge>
    );
  }
  const isActive = hasStarted(reservation.startsAt, now);
  return (
    <Badge variant={isActive ? "success" : "outline"} className="shrink-0">
      {isActive ? "Active" : `Starts ${formatDay(reservation.startsAt)}`}
    </Badge>
  );
}

function useSelectedReservationId(): string | undefined {
  return useSearchParams()?.get("id") ?? undefined;
}
