import type { App } from "@src/components/apps/appBuild/appBuild";
import { useFlag } from "@src/hooks/useFlag";
import { useAppsQuery } from "@src/queries/useAppsQuery";

export const DEPENDENCIES = { useFlag, useAppsQuery };

/** Git deployments with no deployment of their own yet, which the deployments list shows above its rows so they are not lost while they build. */
export function useUnplacedApps({ projectId }: { projectId?: string } = {}, dependencies = DEPENDENCIES): App[] {
  const isEnabled = dependencies.useFlag("git_deployments");
  const { data: apps = [] } = dependencies.useAppsQuery({ enabled: isEnabled });

  if (!isEnabled) return [];

  return apps.filter(app => !app.productionDeploymentId && (!projectId || app.projectId === projectId));
}
