"use client";
import { type FC, useState } from "react";
import { Badge, Card, Checkbox } from "@akashnetwork/ui/components";

import { AlertStatus } from "@src/components/alerts/AlertStatus/AlertStatus";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { useActiveReservations } from "@src/hooks/useActiveReservations";
import { useNow } from "./reservationFormat";
import { type ReservationAlertPreview, useReservationAlertsPreview, useReservationUsagePreview } from "./reservationPreview";

export const DEPENDENCIES = { useActiveReservations, useReservationUsagePreview, useReservationAlertsPreview, useNow };

type Props = { dependencies?: typeof DEPENDENCIES };

const COLUMN_HEADERS = ["Enabled", "Alert", "When", "Status"];
const ROW_GRID = "grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 lg:grid-cols-[72px_200px_minmax(0,1fr)_110px]";

/** Shown only to a team with a reservation running today and the reservations flag on; anyone else sees Alerts as it was. */
export const ReservationAlertsSection: FC<Props> = ({ dependencies: d = DEPENDENCIES }) => {
  const reservations = d.useActiveReservations();
  const now = d.useNow();
  const { data: usage } = d.useReservationUsagePreview(reservations, now);
  const { data: alerts, isPreview } = d.useReservationAlertsPreview(reservations, usage, now);
  const [disabledIds, setDisabledIds] = useState<ReadonlySet<ReservationAlertPreview["id"]>>(new Set());

  if (!reservations.length) return null;

  const toggle = (id: ReservationAlertPreview["id"], enabled: boolean) =>
    setDisabledIds(current => {
      const next = new Set(current);
      if (enabled) next.delete(id);
      else next.add(id);
      return next;
    });
  const enabledCount = alerts.filter(alert => !disabledIds.has(alert.id)).length;

  return (
    <div className="mb-6 flex flex-col gap-3">
      <SettingsSection
        title="Reservation alerts"
        aside={
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            {`${enabledCount} of ${alerts.length} enabled`}
            {isPreview && (
              <Badge variant="outline" title="Sample states until reservation alerts can be set">
                Preview
              </Badge>
            )}
          </span>
        }
      >
        {isPreview && (
          <p className="mb-3 text-xs text-muted-foreground">
            A preview: these alerts don&apos;t send anything yet, and turning one on or off isn&apos;t saved.
          </p>
        )}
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
                <div
                  key={alert.id}
                  role="row"
                  data-enabled={!disabledIds.has(alert.id)}
                  className={`${ROW_GRID} border-t py-3.5 first:border-t-0 data-[enabled=false]:opacity-60 lg:first:border-t`}
                >
                  <span role="cell">
                    <Checkbox
                      checked={!disabledIds.has(alert.id)}
                      onCheckedChange={checked => toggle(alert.id, checked === true)}
                      aria-label={`Enable ${alert.name} alert`}
                    />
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
                </div>
              ))}
            </div>
          </div>
        </Card>
      </SettingsSection>
      <p className="text-[13px] text-muted-foreground">
        Reserved deployments still take a deposit and pay from your balance, so keep their Deployment Balance alerts on.
      </p>
    </div>
  );
};
