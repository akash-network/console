"use client";
import type { FC } from "react";
import { useEffect, useState } from "react";
import { Button, Skeleton } from "@akashnetwork/ui/components";
import { format } from "date-fns";

import { SettingsCard, SettingsRow } from "@src/components/layout/SettingsCard/SettingsCard";
import { SettingsSection } from "@src/components/layout/SettingsSection/SettingsSection";
import { canManageCloudflare } from "@src/components/organizations/organizationAccess";
import { useFlag } from "@src/hooks/useFlag";
import { useCloudflareConnectionQuery } from "@src/queries/useCloudflareConnectionQueries";
import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import type { OrganizationOutput } from "@src/types/organization";
import { AuthorizeCloudflareButton } from "./AuthorizeCloudflareButton";
import { CloudflareDomainsForm } from "./CloudflareDomainsForm";
import { CloudflareTokenForm } from "./CloudflareTokenForm";
import { DisconnectCloudflareDialog } from "./DisconnectCloudflareDialog";

export const DEPENDENCIES = {
  useFlag,
  useCloudflareConnectionQuery,
  AuthorizeCloudflareButton,
  CloudflareDomainsForm,
  CloudflareTokenForm,
  DisconnectCloudflareDialog
};

type Props = {
  organization: Pick<OrganizationOutput, "role">;
  dependencies?: typeof DEPENDENCIES;
};

export const CloudflareSection: FC<Props> = ({ organization, dependencies: d = DEPENDENCIES }) => {
  const isAvailable = d.useFlag("deployment_failover") && canManageCloudflare(organization.role);
  const { data, isError, refetch } = d.useCloudflareConnectionQuery({ enabled: isAvailable });
  const [openForm, setOpenForm] = useState<"token" | "domains">();
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const connection = data?.connection;
  const canAuthorize = !!data?.canAuthorize;
  const closeForm = () => setOpenForm(undefined);
  const canChooseDomains = connection?.method === "authorization" && !connection.needsReconnecting;
  const hasNoDomains = connection?.domains.length === 0;
  const isChoosingDomains = canChooseDomains && (openForm === "domains" || (hasNoDomains && !openForm));
  const isDomainsFormOutdated = openForm === "domains" && connection !== undefined && !canChooseDomains;

  useEffect(
    function closeDomainsFormOnceTheyCannotBeChosen() {
      if (isDomainsFormOutdated) setOpenForm(undefined);
    },
    [isDomainsFormOutdated]
  );

  useEffect(
    function closeDialogOnceDisconnected() {
      if (connection === null) setIsDialogOpen(false);
    },
    [connection]
  );

  if (!isAvailable) return null;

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
          {connection === null && !openForm && (
            <>
              {canAuthorize && <d.AuthorizeCloudflareButton>Connect</d.AuthorizeCloudflareButton>}
              <Button type="button" variant={canAuthorize ? "ghost" : "outline"} size="md" onClick={() => setOpenForm("token")}>
                {canAuthorize ? "Use an API token" : "Connect"}
              </Button>
            </>
          )}
          {connection?.needsReconnecting && canAuthorize && <d.AuthorizeCloudflareButton>Connect again</d.AuthorizeCloudflareButton>}
          {connection?.needsReconnecting && !canAuthorize && !openForm && (
            <Button type="button" variant="outline" size="md" onClick={() => setOpenForm("token")}>
              Use an API token
            </Button>
          )}
          {canChooseDomains && !hasNoDomains && !openForm && (
            <Button type="button" variant="outline" size="md" onClick={() => setOpenForm("domains")}>
              Change domains
            </Button>
          )}
          {connection?.method === "api_token" && !openForm && (
            <Button type="button" variant="outline" size="md" onClick={() => setOpenForm("token")}>
              Replace token
            </Button>
          )}
          {connection && (connection.method === "authorization" || !openForm) && (
            <Button type="button" variant="outline" size="md" onClick={() => setIsDialogOpen(true)}>
              Disconnect
            </Button>
          )}
        </SettingsRow>
        {isChoosingDomains && (
          <d.CloudflareDomainsForm
            chosenDomains={connection.domains}
            canAuthorize={canAuthorize}
            onUseToken={() => setOpenForm("token")}
            onClose={hasNoDomains ? undefined : closeForm}
          />
        )}
        {openForm === "token" && <d.CloudflareTokenForm onClose={closeForm} />}
      </SettingsCard>
      {isDialogOpen && connection && <d.DisconnectCloudflareDialog method={connection.method} onClose={() => setIsDialogOpen(false)} />}
    </SettingsSection>
  );
};

const ConnectionDescription: FC<{ connection: CloudflareConnection | null | undefined; isError: boolean }> = ({ connection, isError }) => {
  if (connection === undefined && isError) return "Couldn't load the connection.";
  if (!connection) return "Lets Console point your domains at the new provider when failover moves a deployment.";
  if (connection.needsReconnecting) return <span className="text-destructive">Cloudflare no longer gives Console access. Connect it again.</span>;
  if (!connection.domains.length) return "Choose the domains Console can update.";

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
