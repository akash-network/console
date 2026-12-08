import type { App } from "@src/components/apps/appBuild/appBuild";
import { useFlag } from "@src/hooks/useFlag";
import { useAppsQuery } from "@src/queries/useAppsQuery";

export const DEPENDENCIES = { useFlag, useAppsQuery };

/** The Git-connected App whose production runs as this deployment, which is what makes it a Git deployment. */
export function useDeploymentApp(dseq: string, dependencies = DEPENDENCIES): App | undefined {
  const isEnabled = dependencies.useFlag("git_deployments");
  const { data: apps } = dependencies.useAppsQuery({ enabled: isEnabled });

  return isEnabled ? apps?.find(app => app.productionDeploymentId === dseq) : undefined;
}
