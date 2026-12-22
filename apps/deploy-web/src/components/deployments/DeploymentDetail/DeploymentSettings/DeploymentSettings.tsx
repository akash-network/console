"use client";
import type { FC } from "react";

import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { ReservedDeploymentBilling } from "@src/components/reservations/ReservedDeploymentBilling";
import { describeGpus } from "@src/components/reservations/reservedDeployments";
import { useDeploymentReservation } from "@src/components/reservations/useReservedDeployments";
import { useCanManageDeployment } from "@src/hooks/useCanManageDeployment/useCanManageDeployment";
import { useUser } from "@src/hooks/useUser";
import { useDeploymentSettingQuery } from "@src/queries/deploymentSettingsQuery";
import type { DeploymentDto, LeaseDto } from "@src/types/deployment";
import { DeploymentBillingSection } from "./DeploymentBillingSection";
import { DeploymentDangerZone } from "./DeploymentDangerZone";
import { DeploymentNotificationsSection } from "./DeploymentNotificationsSection";

export const DEPENDENCIES = {
  useUser,
  useDeploymentSettingQuery,
  DeploymentBillingSection,
  ReservedDeploymentBilling,
  useDeploymentReservation,
  DeploymentNotificationsSection,
  DeploymentDangerZone,
  useCanManageDeployment
};

export interface DeploymentSettingsProps {
  deployment: DeploymentDto;
  leases: LeaseDto[] | null | undefined;
  onDeploymentChange: () => void;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentSettings: FC<DeploymentSettingsProps> = ({ deployment, leases, onDeploymentChange, dependencies: d = DEPENDENCIES }) => {
  const { user } = d.useUser();
  const isAlertsEnabled = !!user?.userId;
  const isActive = deployment.state === "active";
  const { canManage } = d.useCanManageDeployment(deployment.dseq);
  const { data: settings } = d.useDeploymentSettingQuery({ dseq: deployment.dseq });
  const showsBillingSection = !!settings?.runtimeLimitHours;
  const reserved = d.useDeploymentReservation(deployment.dseq, leases);
  const reservation = reserved?.reservation;
  const reservedGpus = reserved && describeGpus(reserved.gpuCount, reserved.reservation.gpuModel);

  return (
    <div className="space-y-7">
      {(showsBillingSection || reservation) && canManage && (
        <SettingsSection title="Billing">
          <div className="space-y-4">
            {reserved && (
              <d.ReservedDeploymentBilling reservation={reserved.reservation} gpuCount={reserved.gpuCount} runtimeLimitHours={settings?.runtimeLimitHours} />
            )}
            {showsBillingSection && <d.DeploymentBillingSection deployment={deployment} leases={leases} onFundsChanged={onDeploymentChange} />}
          </div>
        </SettingsSection>
      )}

      <SettingsSection title="Notifications">
        <d.DeploymentNotificationsSection deployment={deployment} isEnabled={isAlertsEnabled} isReserved={!!reservation} />
      </SettingsSection>

      {isActive && canManage && (
        <SettingsSection title="Danger zone" destructive>
          <d.DeploymentDangerZone deployment={deployment} onClosed={onDeploymentChange} reservedGpus={reservedGpus} />
        </SettingsSection>
      )}
    </div>
  );
};
