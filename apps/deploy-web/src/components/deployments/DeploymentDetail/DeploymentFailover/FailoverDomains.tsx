"use client";
import type { FC } from "react";
import Link from "next/link";

import { canManageCloudflare } from "@src/components/organizations/organizationAccess";
import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import type { DeploymentFailover } from "@src/types/deployment-failover";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = { useActiveOrganization };

type Props = {
  domains: DeploymentFailover["domains"];
  dependencies?: typeof DEPENDENCIES;
};

export const FailoverDomains: FC<Props> = ({ domains, dependencies: d = DEPENDENCIES }) => {
  const { activeOrganization } = d.useActiveOrganization();
  const canConnect = !!activeOrganization && canManageCloudflare(activeOrganization.role) && domains.some(({ isUpdatedByConsole }) => !isUpdatedByConsole);

  return (
    <div className="space-y-2 border-t px-[18px] py-4 first:border-t-0">
      <h3 className="text-sm font-semibold leading-5">Domains after a move</h3>
      <ul className="space-y-1.5 text-[13px]">
        {domains.map(({ domain, isUpdatedByConsole }) => (
          <li key={domain} className="flex flex-wrap justify-between gap-x-4">
            <span className="[overflow-wrap:anywhere]">{domain}</span>
            <span className="text-muted-foreground">{isUpdatedByConsole ? "Console updates the CNAME" : "You update the DNS"}</span>
          </li>
        ))}
      </ul>
      {canConnect && (
        <p className="text-[13px] text-muted-foreground">
          <Link
            href={activeOrganization.type === "team" ? UrlService.organizationSettings() : UrlService.userSettings()}
            className="font-medium text-foreground underline underline-offset-2"
          >
            Connect Cloudflare
          </Link>{" "}
          to have Console update them.
        </p>
      )}
    </div>
  );
};
