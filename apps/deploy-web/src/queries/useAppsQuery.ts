import { useQueryClient } from "@tanstack/react-query";

import { isUnfinishedBuild } from "@src/components/apps/appBuild/appBuild";
import { useServices } from "@src/context/ServicesProvider";

const BUILD_REFRESH_MS = 2_000;
const LIST_REFRESH_MS = 4_000;
/** A push starts a deployment nobody on the page asked for, so an idle page still looks for one now and then. */
const IDLE_REFRESH_MS = 10_000;

/** Refreshes faster while some App is still building or deploying. */
export function useAppsQuery({ enabled = true }: { enabled?: boolean } = {}) {
  const { api } = useServices();

  return api.v1.listApps.useQuery(undefined, {
    enabled,
    select: response => response.data,
    refetchInterval: query => (query.state.data?.data.some(app => isUnfinishedBuild(app.latestBuild)) ? LIST_REFRESH_MS : IDLE_REFRESH_MS)
  });
}

export function useAppQuery(appId: string) {
  const { api } = useServices();

  return api.v1.getApp.useQuery(
    { id: appId },
    {
      select: response => response.data,
      refetchInterval: query => (isUnfinishedBuild(query.state.data?.data.latestBuild) ? BUILD_REFRESH_MS : IDLE_REFRESH_MS)
    }
  );
}

export function useAppBuildsQuery(appId: string) {
  const { api } = useServices();

  return api.v1.listAppBuilds.useQuery(
    { id: appId },
    {
      select: response => response.data,
      refetchInterval: query => (query.state.data?.data.some(isUnfinishedBuild) ? BUILD_REFRESH_MS : IDLE_REFRESH_MS)
    }
  );
}

/** Polls the build with its log until it ends, which is what makes the log read as live. */
export function useAppBuildQuery(appId: string, buildId: string) {
  const { api } = useServices();

  return api.v1.getAppBuild.useQuery(
    { id: appId, buildId },
    {
      select: response => response.data,
      refetchInterval: query => (!query.state.data || isUnfinishedBuild(query.state.data.data) ? BUILD_REFRESH_MS : false)
    }
  );
}

export function useGithubInstallationsQuery() {
  const { api } = useServices();

  return api.v1.listGithubInstallations.useQuery(undefined, { select: response => response.data });
}

export function useGithubRepositoriesQuery(installationId: string | undefined) {
  const { api } = useServices();

  return api.v1.listGithubInstallationRepositories.useQuery({ id: installationId ?? "" }, { enabled: !!installationId, select: response => response.data });
}

export function useCreateGithubInstallUrlMutation() {
  const { api } = useServices();

  return api.v1.createGithubInstallUrl.useMutation();
}

export function useCreateGithubAuthorizeUrlMutation() {
  const { api } = useServices();

  return api.v1.createGithubAuthorizeUrl.useMutation();
}

export function useCreateGithubAuthorizationMutation() {
  const { api } = useServices();

  return api.v1.createGithubAuthorization.useMutation();
}

export function useConnectGithubInstallationMutation() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.createGithubInstallation.useMutation({
    onSuccess: () => queryClient.invalidateQueries({ queryKey: api.v1.listGithubInstallations.getKey() })
  });
}

export function usePreviewAppRepositoryMutation() {
  const { api } = useServices();

  return api.v1.previewAppRepository.useMutation();
}

export function useCreateAppMutation() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.createApp.useMutation({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.v1.listApps.getKey() }) });
}

export function useDeleteAppMutation() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return api.v1.deleteApp.useMutation({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.v1.listApps.getKey() }) });
}

function useRefreshApp() {
  const { api } = useServices();
  const queryClient = useQueryClient();

  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: api.v1.getApp.getKey() }),
      queryClient.invalidateQueries({ queryKey: api.v1.listAppBuilds.getKey() })
    ]);
}

/** Starts a build of the newest commit, so the App and its history refresh to show it. */
export function useRedeployAppMutation() {
  const { api } = useServices();

  return api.v1.createAppBuild.useMutation({ onSuccess: useRefreshApp() });
}

export function useRollbackAppMutation() {
  const { api } = useServices();

  return api.v1.createAppBuildRollback.useMutation({ onSuccess: useRefreshApp() });
}
