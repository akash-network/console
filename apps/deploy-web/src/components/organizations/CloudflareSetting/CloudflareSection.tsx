"use client";
import type { FC } from "react";
import { useState } from "react";
import { Button, Skeleton } from "@akashnetwork/ui/components";
import { format } from "date-fns";

import { SettingsCard, SettingsRow } from "@src/components/layout/SettingsCard/SettingsCard";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { canManageCloudflare } from "@src/components/organizations/organizationAccess";
import { useFlag } from "@src/hooks/useFlag";
import { useCloudflareConnectionQuery } from "@src/queries/useCloudflareConnectionQueries";
import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import type { OrganizationOutput } from "@src/types/organization";
import { CloudflareTokenForm } from "./CloudflareTokenForm";
import { DisconnectCloudflareDialog } from "./DisconnectCloudflareDialog";

export const DEPENDENCIES = { useFlag, useCloudflareConnectionQuery, CloudflareTokenForm, DisconnectCloudflareDialog };

type Props = {
  organization: Pick<OrganizationOutput, "role">;
  dependencies?: typeof DEPENDENCIES;
};

export const CloudflareSection: FC<Props> = ({ organization, dependencies: d = DEPENDENCIES }) => {
  const isAvailable = d.useFlag("deployment_failover") && canManageCloudflare(organization.role);
  const { data: connection, isError, refetch } = d.useCloudflareConnectionQuery({ enabled: isAvailable });
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  if (!isAvailable) return null;

  const openForm = () => setIsFormOpen(true);

  return (
    <SettingsSection title="Domains">
      <SettingsCard>
        <SettingsRow label="Cloudflare" description={<ConnectionDescription connection={connection} isError={isError} />}>
          {connection === undefined && isError && (
            <Button type="button" variant="outline" size="md" onClick={() => refetch()}>
              Try again
            </Button>
          )}
          {connection === undefined && !isError && <Skeleton className="h-9 w-24" />}
          {connection === null && !isFormOpen && (
            <Button type="button" variant="outline" size="md" onClick={openForm}>
              Connect
            </Button>
          )}
          {connection && !isFormOpen && (
            <>
              <Button type="button" variant="outline" size="md" onClick={openForm}>
                Replace token
              </Button>
              <Button type="button" variant="outline" size="md" onClick={() => setIsDialogOpen(true)}>
                Disconnect
              </Button>
            </>
          )}
        </SettingsRow>
        {isFormOpen && <d.CloudflareTokenForm onClose={() => setIsFormOpen(false)} />}
      </SettingsCard>
      {isDialogOpen && <d.DisconnectCloudflareDialog onClose={() => setIsDialogOpen(false)} />}
    </SettingsSection>
  );
};

const ConnectionDescription: FC<{ connection: CloudflareConnection | null | undefined; isError: boolean }> = ({ connection, isError }) => {
  if (!connection && isError) return "Couldn't load the connection.";
  if (!connection) return "Lets Console point your domains at the new provider when failover moves a deployment.";

  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt) : undefined;
  const hasExpired = !!expiresAt && expiresAt <= new Date();

  return (
    <>
      <span className="[overflow-wrap:anywhere]">Console can update {connection.domains.join(", ")}.</span>
      {expiresAt && (
        <span className={hasExpired ? "block text-destructive" : "block"}>
          {hasExpired ? `The token expired on ${format(expiresAt, "MMM d, yyyy")}. Replace it.` : `The token expires on ${format(expiresAt, "MMM d, yyyy")}.`}
        </span>
      )}
    </>
  );
};
