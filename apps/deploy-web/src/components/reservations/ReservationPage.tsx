"use client";
import type { FC } from "react";
import { Card, Skeleton } from "@akashnetwork/ui/components";
import { NextSeo } from "next-seo";

import Layout from "@src/components/layout/Layout";
import { SettingsLayout } from "@src/components/layout/SettingsLayout/SettingsLayout";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import { describeHardware, formatCents, formatDay, timeLeft, useNow } from "./reservationFormat";

export const DEPENDENCIES = { Layout, SettingsLayout, useFlag, useTeamReservationsQuery, useNow };

type Props = { dependencies?: typeof DEPENDENCIES };

export const ReservationPage: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const { data: reservations, isLoading, isError } = d.useTeamReservationsQuery();
  const now = d.useNow();

  return (
    <d.Layout disableContainer containerClassName="flex h-full flex-col justify-between">
      <NextSeo title="Reservation" />
      <d.SettingsLayout title="Reservation" description="GPUs held for your team on a provider, paid by the month.">
        {!isEnabled || (!isLoading && !isError && !reservations?.length) ? (
          <p className="text-sm text-muted-foreground">This team has no reservation.</p>
        ) : isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : isError ? (
          <p className="text-sm text-muted-foreground">{"Couldn't load your reservation. Refresh the page to try again."}</p>
        ) : (
          reservations!.map(reservation => <ReservationCard key={reservation.id} reservation={reservation} now={now} />)
        )}
      </d.SettingsLayout>
    </d.Layout>
  );
};

function ReservationCard({ reservation, now }: { reservation: TeamReservation; now: Date }) {
  const stats = [
    { label: "Reserved", value: `${reservation.gpuCount} GPUs` },
    { label: "Monthly fee", value: formatCents(reservation.monthlyFeeCents) },
    { label: "Term", value: `${formatDay(reservation.startsAt)} – ${formatDay(reservation.endsAt)}` },
    { label: "Time left", value: timeLeft(reservation.endsAt, now) }
  ];

  return (
    <SettingsSection title={describeHardware(reservation)}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(stat => (
          <Card key={stat.label} className="flex flex-col gap-1 rounded-xl p-5 shadow-none">
            <span className="text-sm text-muted-foreground">{stat.label}</span>
            <span className="text-xl font-semibold">{stat.value}</span>
          </Card>
        ))}
      </div>
      <Card className="mt-4 flex flex-col gap-1 rounded-xl p-5 shadow-none">
        <span className="text-sm font-semibold">{describeHardware(reservation)}</span>
        <span className="break-all font-mono text-[13px] text-muted-foreground">{reservation.providerAddress}</span>
        <span className="mt-2 text-sm text-muted-foreground">
          Held for your team until {formatDay(reservation.endsAt)}. Each month is invoiced to the team, due 30 days later.
        </span>
      </Card>
    </SettingsSection>
  );
}
