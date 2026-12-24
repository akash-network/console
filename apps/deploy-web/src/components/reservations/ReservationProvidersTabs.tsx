"use client";
import type { FC, ReactNode } from "react";
import { useState } from "react";
import { Badge, Card, Tabs, TabsContent, TabsList, TabsTrigger } from "@akashnetwork/ui/components";
import { Server } from "lucide-react";
import Link from "next/link";

import { formatOptionalUptime } from "@src/components/providers/providerSummary/providerSummary";
import { useFlag } from "@src/hooks/useFlag";
import { useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { ApiProviderList } from "@src/types/provider";
import { UrlService } from "@src/utils/urlUtils";
import { hasEnded, hasStarted, reservedProviderName, useNow } from "./reservationFormat";

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useProvidersByAddresses, useNow };

type Props = { children: ReactNode; dependencies?: typeof DEPENDENCIES };

type ReservedProvider = { address: string; gpuModels: string[]; gpuCount: number; provider?: ApiProviderList };

type ProvidersTab = "all" | "reserved";

const TAB_TRIGGER_CLASS_NAME = "rounded-[9px] px-4 py-[7px] text-[13.5px] data-[state=active]:bg-background";
const COLUMN_HEADERS = ["Provider", "Region", "GPU", "GPUs", "Uptime (30d)"];
const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 md:grid-cols-[minmax(0,1fr)_140px_120px_110px_110px]";

export const ReservationProvidersTabs: FC<Props> = ({ children, dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const { data: reservations } = d.useTeamReservationsQuery();
  const [tab, setTab] = useState<ProvidersTab>("all");
  const now = d.useNow();
  const inEffect = (reservations ?? []).filter(({ startsAt, endsAt }) => hasStarted(startsAt, now) && !hasEnded(endsAt, now));
  const reserved = isEnabled ? groupByProvider(inEffect) : [];
  const { data: providers } = d.useProvidersByAddresses(
    reserved.map(({ address }) => address),
    { enabled: reserved.length > 0 }
  );

  if (!isEnabled) return <>{children}</>;

  const pinned = reserved.map(entry => ({ ...entry, provider: providers.find(provider => provider.owner === entry.address) }));
  const hasPinned = pinned.length > 0;

  return (
    <Tabs value={hasPinned ? tab : "all"} onValueChange={value => setTab(value as ProvidersTab)} className={hasPinned ? "pt-4" : undefined}>
      {hasPinned && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="rounded-xl">
            <TabsTrigger value="all" className={TAB_TRIGGER_CLASS_NAME}>
              All providers
            </TabsTrigger>
            <TabsTrigger value="reserved" className={TAB_TRIGGER_CLASS_NAME}>
              {`In your reservation · ${pinned.length}`}
            </TabsTrigger>
          </TabsList>
          <span className="text-[13px] text-muted-foreground">
            {pinned.length === 1 ? "Your provider is pinned to the top" : `Your ${pinned.length} providers are pinned to the top`}
          </span>
        </div>
      )}
      <TabsContent value="all" className={hasPinned ? "mt-4" : "mt-0"}>
        {hasPinned && <ReservedProvidersTable providers={pinned} />}
        {children}
      </TabsContent>
      {hasPinned && (
        <TabsContent value="reserved" className="mt-4">
          <ReservedProvidersTable providers={pinned} />
        </TabsContent>
      )}
    </Tabs>
  );
};

function ReservedProvidersTable({ providers }: { providers: ReservedProvider[] }) {
  return (
    <Card className="overflow-hidden rounded-xl shadow-none">
      <div role="table" aria-label="Providers in your reservation">
        <div role="rowgroup" className="hidden md:block">
          <div role="row" className={`${ROW_GRID} py-3`}>
            {COLUMN_HEADERS.map(header => (
              <span key={header} role="columnheader" className="text-[13px] font-medium text-muted-foreground">
                {header}
              </span>
            ))}
          </div>
        </div>
        <div role="rowgroup">
          {providers.map(({ address, gpuModels, gpuCount, provider }) => (
            <div key={address} role="row" className={`${ROW_GRID} border-t bg-muted/50 py-3 first:border-t-0 md:first:border-t`}>
              <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2 font-semibold">
                  <Link href={UrlService.providerDetail(address)} className="truncate hover:underline">
                    {reservedProviderName(provider, address)}
                  </Link>
                  <Badge variant="outline" className="gap-1.5">
                    <Server className="h-3 w-3" aria-hidden />
                    In your reservation
                  </Badge>
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">{provider?.hostUri ?? address}</span>
              </span>
              <span role="cell" className="hidden text-sm md:block">
                {provider?.ipRegion || "—"}
              </span>
              <span role="cell" className="hidden font-mono text-[13px] md:block">
                {gpuModels.join(", ")}
              </span>
              <span role="cell" className="font-mono text-[13px]">{`${gpuCount} reserved`}</span>
              <span role="cell" className="hidden font-mono text-[13px] md:block">
                {formatOptionalUptime(provider?.uptime30d)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function groupByProvider(reservations: TeamReservation[]): ReservedProvider[] {
  const byAddress = new Map<string, ReservedProvider>();
  reservations.forEach(reservation => {
    const current = byAddress.get(reservation.providerAddress) ?? { address: reservation.providerAddress, gpuModels: [], gpuCount: 0 };
    byAddress.set(reservation.providerAddress, {
      ...current,
      gpuModels: current.gpuModels.includes(reservation.gpuModel) ? current.gpuModels : [...current.gpuModels, reservation.gpuModel],
      gpuCount: current.gpuCount + reservation.gpuCount
    });
  });
  return [...byAddress.values()];
}
