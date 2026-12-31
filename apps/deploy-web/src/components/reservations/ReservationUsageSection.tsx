"use client";
import type { FC } from "react";
import { Badge, Card } from "@akashnetwork/ui/components";

import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useActiveReservations } from "@src/hooks/useActiveReservations";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { formatDay, timeLeft, useNow } from "./reservationFormat";
import type { UsagePreview } from "./reservationPreview";
import { PREVIEW_DAYS, useReservationUsagePreview } from "./reservationPreview";
import type { ReservedProviderLookup } from "./useReservedProviderNames";
import { useReservedProviderNames } from "./useReservedProviderNames";

export const DEPENDENCIES = { useActiveReservations, useReservationUsagePreview, useNow, useReservedProviderNames };

type Props = { dependencies?: typeof DEPENDENCIES };

/** Shown only to a team with a reservation running today and the reservations flag on; anyone else sees Usage as it was. */
export const ReservationUsageSection: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const reservations = d.useActiveReservations();
  const now = d.useNow();
  const { data: usage, isPreview } = d.useReservationUsagePreview(reservations, now);
  const names = d.useReservedProviderNames(reservations.map(reservation => reservation.providerAddress));

  if (!reservations.length) return null;

  const lastEnd = [...reservations].map(({ endsAt }) => endsAt).sort()[reservations.length - 1];

  return (
    <SettingsSection title="Reservation" aside={isPreview && <PreviewBadge />}>
      <div className="flex flex-col gap-4">
        {isPreview && <p className="text-xs text-muted-foreground">Sample numbers built from your reservation, not your team&apos;s real usage yet.</p>}
        <UsageTiles usage={usage} lastEnd={lastEnd} now={now} />
        <DailyUsageChart usage={usage} />
        <ProviderUsageList usage={usage} names={names} />
      </div>
    </SettingsSection>
  );
};

function PreviewBadge() {
  return (
    <Badge variant="outline" title="Sample numbers until reservation usage is tracked">
      Preview data
    </Badge>
  );
}

function UsageTiles({ usage, lastEnd, now }: { usage: UsagePreview; lastEnd: TeamReservation["endsAt"]; now: Date }) {
  const usedShare = usage.reservedGpuHours > 0 ? Math.round((usage.usedGpuHours / usage.reservedGpuHours) * 100) : 0;
  const tiles = [
    { label: "GPU hours used", value: formatHours(usage.usedGpuHours), caption: `of ${formatHours(usage.reservedGpuHours)} reserved · ${usedShare}%` },
    { label: "Idle GPU hours", value: formatHours(usage.idleGpuHours), caption: "Reserved but not running" },
    { label: "Beyond reservation", value: `${formatHours(usage.beyondGpuHours)} GPU-hrs`, caption: "Run past your reserved GPUs" },
    { label: "Term left", value: timeLeft(lastEnd, now), caption: `Ends ${formatDay(lastEnd)}` }
  ];

  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {tiles.map(tile => (
        <Card key={tile.label} role="group" aria-label={tile.label} className="flex min-w-0 flex-col gap-1.5 rounded-xl px-4 py-3.5 shadow-none">
          <span className="font-mono text-[10px] font-medium uppercase leading-4 tracking-[0.08em] text-muted-foreground">{tile.label}</span>
          <span className="truncate font-mono text-[22px] font-semibold tabular-nums leading-7">{tile.value}</span>
          <span className="text-xs text-muted-foreground">{tile.caption}</span>
        </Card>
      ))}
    </div>
  );
}

function DailyUsageChart({ usage }: { usage: UsagePreview }) {
  const ceiling = Math.max(usage.reservedGpuHoursPerDay, ...usage.days.map(day => day.usedGpuHours), 1);

  return (
    <Card className="flex flex-col gap-3 rounded-xl px-5 py-4 shadow-none">
      <div className="flex flex-col gap-1">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">Daily GPU hours</span>
        <span className="text-xs text-muted-foreground">
          {`Each bar is one of the last ${PREVIEW_DAYS} days. The line is what you reserved: ${formatHours(usage.reservedGpuHoursPerDay)} GPU-hours a day.`}
        </span>
      </div>
      <div role="img" aria-label="Daily GPU hours against reserved" className="relative flex h-40 items-end gap-1 border-b">
        <div
          data-testid="reserved-line"
          className="absolute inset-x-0 border-t border-dashed border-muted-foreground"
          style={{ bottom: `${(usage.reservedGpuHoursPerDay / ceiling) * 100}%` }}
        />
        {usage.days.map(day => (
          <div
            key={day.day}
            title={`${day.day}: ${formatHours(day.usedGpuHours)} GPU-hours`}
            className="flex-1 rounded-t-sm bg-foreground/90"
            style={{ height: `${(day.usedGpuHours / ceiling) * 100}%` }}
          />
        ))}
      </div>
      <table className="sr-only">
        <caption>Daily GPU hours</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">GPU-hours used</th>
          </tr>
        </thead>
        <tbody>
          {usage.days.map(day => (
            <tr key={day.day}>
              <td>{day.day}</td>
              <td>{formatHours(day.usedGpuHours)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function ProviderUsageList({ usage, names }: { usage: UsagePreview; names: ReservedProviderLookup }) {
  return (
    <Card className="overflow-hidden rounded-xl shadow-none">
      <ul aria-label="Usage by provider">
        {usage.providers.map(provider => {
          const percent = Math.round(provider.share * 100);
          return (
            <li
              key={`${provider.providerAddress} ${provider.gpuModel}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t px-4 py-3 first:border-t-0 sm:grid-cols-[220px_minmax(0,1fr)_110px_60px]"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-[13px] font-medium">{names.name(provider.providerAddress)}</span>
                <span className="font-mono text-xs text-muted-foreground">{`${provider.gpuCount}× ${provider.gpuModel}`}</span>
              </span>
              <span className="hidden h-2 overflow-hidden rounded-full bg-muted sm:block">
                <span className="block h-full bg-foreground" style={{ width: `${percent}%` }} />
              </span>
              <span className="text-right font-mono text-[13px]">{`${formatHours(provider.usedGpuHours)} GPU-hrs`}</span>
              <span className="hidden text-right font-mono text-xs text-muted-foreground sm:block">{`${percent}%`}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function formatHours(hours: number): string {
  return hours.toLocaleString("en-US");
}
