"use client";
import type { FC } from "react";
import { Badge, Card, Checkbox } from "@akashnetwork/ui/components";

import { AlertStatus } from "@src/components/alerts/AlertStatus/AlertStatus";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useFlag } from "@src/hooks/useFlag";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import { useNow } from "./reservationFormat";
import { previewAlerts, previewUsage } from "./reservationPreview";

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useNow };

type Props = { dependencies?: typeof DEPENDENCIES };

const COLUMN_HEADERS = ["Enabled", "Alert", "When", "Status", "Notification Channel"];
const ROW_GRID = "grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 lg:grid-cols-[72px_200px_minmax(0,1fr)_110px_180px]";

export const ReservationAlertsSection: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const { data: reservations } = d.useTeamReservationsQuery();
  const now = d.useNow();

  if (!isEnabled || !reservations?.length) return null;

  const alerts = previewAlerts(reservations, previewUsage(reservations, now), now);

  return (
    <div className="mb-6 flex flex-col gap-3">
      <SettingsSection
        title="Reservation alerts"
        aside={
          <Badge variant="outline" title="Sample states until reservation alerts can be set">
            Preview
          </Badge>
        }
      >
        <Card className="overflow-hidden rounded-xl shadow-none">
          <div role="table" aria-label="Reservation alerts">
            <div role="rowgroup" className="hidden lg:block">
              <div role="row" className={`${ROW_GRID} py-3`}>
                {COLUMN_HEADERS.map(header => (
                  <span key={header} role="columnheader" className="text-[13px] font-medium text-muted-foreground">
                    {header}
                  </span>
                ))}
              </div>
            </div>
            <div role="rowgroup">
              {alerts.map(alert => (
                <div key={alert.id} role="row" className={`${ROW_GRID} border-t py-3.5 first:border-t-0 lg:first:border-t`}>
                  <span role="cell">
                    <Checkbox checked disabled aria-label={`Enable ${alert.name} alert`} />
                  </span>
                  <span role="cell" className="text-sm font-semibold">
                    {alert.name}
                  </span>
                  <span role="cell" className="col-start-2 row-start-2 text-[13px] text-muted-foreground lg:col-start-auto lg:row-start-auto">
                    {alert.when}
                  </span>
                  <span role="cell" className="col-start-3 row-start-1 justify-self-end lg:col-start-auto lg:row-start-auto lg:justify-self-start">
                    <AlertStatus status={alert.status} />
                  </span>
                  <span role="cell" className="hidden text-sm lg:block">
                    Default
                  </span>
                </div>
              ))}
            </div>
          </div>
        </Card>
      </SettingsSection>
      <p className="text-[13px] text-muted-foreground">
        Deployment Balance alerts don&apos;t apply to reserved deployments: they don&apos;t draw from a balance.
      </p>
    </div>
  );
};
