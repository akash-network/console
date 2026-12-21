import { mock } from "@akashnetwork/dev-config/test/mock";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "bun:test";

import type { createApiSdk } from "@src/services/api-sdk/createApiSdk";
import {
  useAppBuildQuery,
  useAppBuildsQuery,
  useAppQuery,
  useAppsQuery,
  useConnectGithubInstallationMutation,
  useCreateAppMutation,
  useCreateGithubAuthorizationMutation,
  useCreateGithubAuthorizeUrlMutation,
  useCreateGithubInstallUrlMutation,
  useDeleteAppMutation,
  useGithubInstallationsQuery,
  useGithubRepositoriesQuery,
  usePreviewAppRepositoryMutation,
  useRedeployAppMutation,
  useRollbackAppMutation
} from "./useAppsQuery";

import { act } from "@testing-library/react";
import { buildApp, buildAppBuild, buildAppBuildWithLogs } from "@tests/seeders/app";
import { setupQuery } from "@tests/unit/query-client";

type ApiSdk = ReturnType<typeof createApiSdk>;
type Sdk = ApiSdk["v1"];

describe("apps queries", () => {
  describe(useAppsQuery.name, () => {
    it("unwraps the Apps from the response", async () => {
      const apps = [buildApp(), buildApp()];
      const { result } = await setup({ useHook: () => useAppsQuery(), sdk: { listApps: vi.fn<Sdk["listApps"]>().mockResolvedValue({ data: apps }) } });

      expect(result.current.data).toEqual(apps);
    });

    it("asks for the Apps when it is enabled", async () => {
      const listApps = vi.fn<Sdk["listApps"]>().mockResolvedValue({ data: [] });
      const { result } = await setup({ useHook: () => useAppsQuery({ enabled: true }), sdk: { listApps } });

      expect(listApps).toHaveBeenCalledTimes(1);
      expect(result.current.data).toEqual([]);
    });

    it("asks for nothing while it is disabled", async () => {
      const listApps = vi.fn<Sdk["listApps"]>().mockResolvedValue({ data: [buildApp()] });
      const { result } = await setup({ useHook: () => useAppsQuery({ enabled: false }), sdk: { listApps } });

      await advanceBy(60_000);

      expect(listApps).not.toHaveBeenCalled();
      expect(result.current.fetchStatus).toBe("idle");
      expect(result.current.data).toBeUndefined();
    });

    it("refreshes the list every 4 s while any App is building", async () => {
      const listApps = vi.fn<Sdk["listApps"]>().mockResolvedValue({
        data: [buildApp({ latestBuild: buildAppBuild({ status: "ready" }) }), buildApp({ latestBuild: buildAppBuild({ status: "building" }) })]
      });
      await setup({ useHook: () => useAppsQuery(), sdk: { listApps } });

      await advanceBy(3_999);
      expect(listApps).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(listApps).toHaveBeenCalledTimes(2);
    });

    it("refreshes the list every 10 s when no App is building", async () => {
      const listApps = vi.fn<Sdk["listApps"]>().mockResolvedValue({
        data: [buildApp({ latestBuild: buildAppBuild({ status: "ready" }) }), buildApp({ latestBuild: null })]
      });
      await setup({ useHook: () => useAppsQuery(), sdk: { listApps } });

      await advanceBy(9_999);
      expect(listApps).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(listApps).toHaveBeenCalledTimes(2);
    });
  });

  describe(useAppQuery.name, () => {
    it("asks for the App by its id and unwraps it", async () => {
      const app = buildApp({ id: "app-1" });
      const getApp = vi.fn<Sdk["getApp"]>().mockResolvedValue({ data: app });
      const { result } = await setup({ useHook: () => useAppQuery("app-1"), sdk: { getApp } });

      expect(getApp).toHaveBeenCalledWith({ id: "app-1" });
      expect(result.current.data).toEqual(app);
    });

    it("refreshes every 2 s while the latest build is unfinished", async () => {
      const getApp = vi.fn<Sdk["getApp"]>().mockResolvedValue({ data: buildApp({ latestBuild: buildAppBuild({ status: "deploying" }) }) });
      await setup({ useHook: () => useAppQuery("app-1"), sdk: { getApp } });

      await advanceBy(1_999);
      expect(getApp).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(getApp).toHaveBeenCalledTimes(2);
    });

    it("refreshes every 10 s once the latest build has ended", async () => {
      const getApp = vi.fn<Sdk["getApp"]>().mockResolvedValue({ data: buildApp({ latestBuild: buildAppBuild({ status: "failed" }) }) });
      await setup({ useHook: () => useAppQuery("app-1"), sdk: { getApp } });

      await advanceBy(9_999);
      expect(getApp).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(getApp).toHaveBeenCalledTimes(2);
    });
  });

  describe(useAppBuildsQuery.name, () => {
    it("asks for the builds of the App and unwraps them", async () => {
      const builds = [buildAppBuild(), buildAppBuild()];
      const listAppBuilds = vi.fn<Sdk["listAppBuilds"]>().mockResolvedValue({ data: builds });
      const { result } = await setup({ useHook: () => useAppBuildsQuery("app-1"), sdk: { listAppBuilds } });

      expect(listAppBuilds).toHaveBeenCalledWith({ id: "app-1" });
      expect(result.current.data).toEqual(builds);
    });

    it("refreshes every 2 s while any build is unfinished", async () => {
      const listAppBuilds = vi
        .fn<Sdk["listAppBuilds"]>()
        .mockResolvedValue({ data: [buildAppBuild({ status: "ready" }), buildAppBuild({ status: "queued" })] });
      await setup({ useHook: () => useAppBuildsQuery("app-1"), sdk: { listAppBuilds } });

      await advanceBy(1_999);
      expect(listAppBuilds).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(listAppBuilds).toHaveBeenCalledTimes(2);
    });

    it("refreshes every 10 s once every build has ended", async () => {
      const listAppBuilds = vi
        .fn<Sdk["listAppBuilds"]>()
        .mockResolvedValue({ data: [buildAppBuild({ status: "ready" }), buildAppBuild({ status: "cancelled" })] });
      await setup({ useHook: () => useAppBuildsQuery("app-1"), sdk: { listAppBuilds } });

      await advanceBy(9_999);
      expect(listAppBuilds).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(listAppBuilds).toHaveBeenCalledTimes(2);
    });
  });

  describe(useAppBuildQuery.name, () => {
    it("asks for the build of the App and unwraps it", async () => {
      const build = buildAppBuildWithLogs({ id: "build-1" });
      const getAppBuild = vi.fn<Sdk["getAppBuild"]>().mockResolvedValue({ data: build });
      const { result } = await setup({ useHook: () => useAppBuildQuery("app-1", "build-1"), sdk: { getAppBuild } });

      expect(getAppBuild).toHaveBeenCalledWith({ id: "app-1", buildId: "build-1" });
      expect(result.current.data).toEqual(build);
    });

    it("polls every 2 s while the build is unfinished", async () => {
      const getAppBuild = vi.fn<Sdk["getAppBuild"]>().mockResolvedValue({ data: buildAppBuildWithLogs({ status: "building" }) });
      await setup({ useHook: () => useAppBuildQuery("app-1", "build-1"), sdk: { getAppBuild } });

      await advanceBy(1_999);
      expect(getAppBuild).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(getAppBuild).toHaveBeenCalledTimes(2);
    });

    it("stops polling once the build has ended", async () => {
      const getAppBuild = vi.fn<Sdk["getAppBuild"]>().mockResolvedValue({ data: buildAppBuildWithLogs({ status: "ready" }) });
      await setup({ useHook: () => useAppBuildQuery("app-1", "build-1"), sdk: { getAppBuild } });

      await advanceBy(60_000);

      expect(getAppBuild).toHaveBeenCalledTimes(1);
    });

    it("tries again every 2 s until the build is read", async () => {
      const getAppBuild = vi
        .fn<Sdk["getAppBuild"]>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue({ data: buildAppBuildWithLogs({ status: "failed" }) });
      await setup({ useHook: () => useAppBuildQuery("app-1", "build-1"), sdk: { getAppBuild } });

      await advanceBy(1_999);
      expect(getAppBuild).toHaveBeenCalledTimes(1);
      await advanceBy(1);
      expect(getAppBuild).toHaveBeenCalledTimes(2);
      await advanceBy(60_000);
      expect(getAppBuild).toHaveBeenCalledTimes(2);
    });
  });

  describe(useGithubInstallationsQuery.name, () => {
    it("unwraps the connected GitHub accounts", async () => {
      const connection = { isConfigured: true, installations: [{ id: "inst-1", accountLogin: "acme", accountType: "Organization" }] };
      const { result } = await setup({
        useHook: () => useGithubInstallationsQuery(),
        sdk: { listGithubInstallations: vi.fn<Sdk["listGithubInstallations"]>().mockResolvedValue({ data: connection }) }
      });

      expect(result.current.data).toEqual(connection);
    });
  });

  describe(useGithubRepositoriesQuery.name, () => {
    it("asks for the repositories of the chosen account and unwraps them", async () => {
      const repositories = [{ name: "acme/web", isPrivate: true, defaultBranch: "main" }];
      const listGithubInstallationRepositories = vi.fn<Sdk["listGithubInstallationRepositories"]>().mockResolvedValue({ data: repositories });
      const { result } = await setup({ useHook: () => useGithubRepositoriesQuery("inst-1"), sdk: { listGithubInstallationRepositories } });

      expect(listGithubInstallationRepositories).toHaveBeenCalledWith({ id: "inst-1" });
      expect(result.current.data).toEqual(repositories);
    });

    it("asks for nothing until an account is chosen", async () => {
      const listGithubInstallationRepositories = vi.fn<Sdk["listGithubInstallationRepositories"]>().mockResolvedValue({ data: [] });
      const { result } = await setup({ useHook: () => useGithubRepositoriesQuery(undefined), sdk: { listGithubInstallationRepositories } });

      await advanceBy(60_000);

      expect(listGithubInstallationRepositories).not.toHaveBeenCalled();
      expect(result.current.fetchStatus).toBe("idle");
    });
  });

  describe(useCreateGithubInstallUrlMutation.name, () => {
    it("returns the address GitHub installs from", async () => {
      const createGithubInstallUrl = vi
        .fn<Sdk["createGithubInstallUrl"]>()
        .mockResolvedValue({ data: { url: "https://github.com/apps/console/installations/new" } });
      const { result } = await setup({ useHook: () => useCreateGithubInstallUrlMutation(), sdk: { createGithubInstallUrl } });

      const response = await act(() => result.current.mutateAsync(undefined));

      expect(response).toEqual({ data: { url: "https://github.com/apps/console/installations/new" } });
      expect(createGithubInstallUrl).toHaveBeenCalledOnce();
    });
  });

  describe(useCreateGithubAuthorizeUrlMutation.name, () => {
    it("returns the address GitHub authorizes from", async () => {
      const createGithubAuthorizeUrl = vi
        .fn<Sdk["createGithubAuthorizeUrl"]>()
        .mockResolvedValue({ data: { url: "https://github.com/login/oauth/authorize?client_id=console" } });
      const { result } = await setup({ useHook: () => useCreateGithubAuthorizeUrlMutation(), sdk: { createGithubAuthorizeUrl } });

      const response = await act(() => result.current.mutateAsync(undefined));

      expect(response).toEqual({ data: { url: "https://github.com/login/oauth/authorize?client_id=console" } });
      expect(createGithubAuthorizeUrl).toHaveBeenCalledOnce();
    });
  });

  describe(useCreateGithubAuthorizationMutation.name, () => {
    it("returns the installations GitHub lets the user connect", async () => {
      const installations = [{ accountLogin: "acme", accountType: "Organization", connectedId: null, choice: "signed-choice" }];
      const createGithubAuthorization = vi.fn<Sdk["createGithubAuthorization"]>().mockResolvedValue({ data: { installations } });
      const { result } = await setup({ useHook: () => useCreateGithubAuthorizationMutation(), sdk: { createGithubAuthorization } });

      const response = await act(() => result.current.mutateAsync({ data: { code: "code", state: "state" } }));

      expect(createGithubAuthorization).toHaveBeenCalledWith({ data: { code: "code", state: "state" } });
      expect(response).toEqual({ data: { installations } });
    });
  });

  describe(usePreviewAppRepositoryMutation.name, () => {
    it("asks what Console finds in the repository", async () => {
      const preview = {
        repository: "acme/web",
        isPrivate: false,
        defaultBranch: "main",
        branches: ["main"],
        preset: { id: "next", label: "Next.js" },
        readiness: [],
        suggestedName: "web"
      };
      const previewAppRepository = vi.fn<Sdk["previewAppRepository"]>().mockResolvedValue({ data: preview });
      const { result } = await setup({ useHook: () => usePreviewAppRepositoryMutation(), sdk: { previewAppRepository } });

      const response = await act(() => result.current.mutateAsync({ data: { repository: "acme/web", githubInstallationId: "inst-1" } }));

      expect(previewAppRepository).toHaveBeenCalledWith({ data: { repository: "acme/web", githubInstallationId: "inst-1" } });
      expect(response).toEqual({ data: preview });
    });
  });

  describe(useConnectGithubInstallationMutation.name, () => {
    it("connects the account and refreshes the connected accounts", async () => {
      const createGithubInstallation = vi
        .fn<Sdk["createGithubInstallation"]>()
        .mockResolvedValue({ data: { id: "inst-1", accountLogin: "acme", accountType: "Organization" } });
      const { result, invalidateQueries } = await setup({ useHook: () => useConnectGithubInstallationMutation(), sdk: { createGithubInstallation } });

      await act(() => result.current.mutateAsync({ data: { installationId: "42", code: "code", state: "state" } }));

      expect(createGithubInstallation).toHaveBeenCalledWith({ data: { installationId: "42", code: "code", state: "state" } });
      expect(invalidateQueries).toHaveBeenCalledTimes(1);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listGithubInstallations"] });
    });
  });

  describe(useCreateAppMutation.name, () => {
    it("creates the App and refreshes the list of Apps", async () => {
      const createApp = vi.fn<Sdk["createApp"]>().mockResolvedValue({ data: { ...buildApp(), readiness: [] } });
      const { result, invalidateQueries } = await setup({ useHook: () => useCreateAppMutation(), sdk: { createApp } });

      await act(() => result.current.mutateAsync({ data: { name: "web", repository: "acme/web" } }));

      expect(createApp).toHaveBeenCalledWith({ data: { name: "web", repository: "acme/web" } });
      expect(invalidateQueries).toHaveBeenCalledTimes(1);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listApps"] });
    });
  });

  describe(useDeleteAppMutation.name, () => {
    it("deletes the App and refreshes the list of Apps", async () => {
      const deleteApp = vi.fn<Sdk["deleteApp"]>().mockResolvedValue(undefined);
      const { result, invalidateQueries } = await setup({ useHook: () => useDeleteAppMutation(), sdk: { deleteApp } });

      await act(() => result.current.mutateAsync({ id: "app-1" }));

      expect(deleteApp).toHaveBeenCalledWith({ id: "app-1" });
      expect(invalidateQueries).toHaveBeenCalledTimes(1);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listApps"] });
    });
  });

  describe(useRedeployAppMutation.name, () => {
    it("starts a build and refreshes the App and its history", async () => {
      const createAppBuild = vi.fn<Sdk["createAppBuild"]>().mockResolvedValue({ data: buildAppBuild() });
      const { result, invalidateQueries } = await setup({ useHook: () => useRedeployAppMutation(), sdk: { createAppBuild } });

      await act(() => result.current.mutateAsync({ id: "app-1" }));

      expect(createAppBuild).toHaveBeenCalledWith({ id: "app-1" });
      expect(invalidateQueries).toHaveBeenCalledTimes(2);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "getApp"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listAppBuilds"] });
    });
  });

  describe(useRollbackAppMutation.name, () => {
    it("rolls back to the build and refreshes the App and its history", async () => {
      const createAppBuildRollback = vi.fn<Sdk["createAppBuildRollback"]>().mockResolvedValue({ data: buildAppBuild() });
      const { result, invalidateQueries } = await setup({ useHook: () => useRollbackAppMutation(), sdk: { createAppBuildRollback } });

      await act(() => result.current.mutateAsync({ id: "app-1", buildId: "build-1" }));

      expect(createAppBuildRollback).toHaveBeenCalledWith({ id: "app-1", buildId: "build-1" });
      expect(invalidateQueries).toHaveBeenCalledTimes(2);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "getApp"] });
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["v1", "listAppBuilds"] });
    });
  });

  async function advanceBy(milliseconds: number) {
    await act(() => vi.advanceTimersByTimeAsync(milliseconds));
  }

  async function setup<T>(input: { useHook: () => T; sdk: Partial<Sdk> }) {
    vi.useFakeTimers();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const sdk = mock<Sdk>({
      listApps: vi.fn(),
      getApp: vi.fn(),
      listAppBuilds: vi.fn(),
      getAppBuild: vi.fn(),
      listGithubInstallations: vi.fn(),
      listGithubInstallationRepositories: vi.fn(),
      createGithubInstallUrl: vi.fn(),
      createGithubAuthorizeUrl: vi.fn(),
      createGithubAuthorization: vi.fn(),
      createGithubInstallation: vi.fn(),
      previewAppRepository: vi.fn(),
      createApp: vi.fn(),
      deleteApp: vi.fn(),
      createAppBuild: vi.fn(),
      createAppBuildRollback: vi.fn(),
      ...input.sdk
    });
    const api = createProxy<ApiSdk>(mock<ApiSdk>({ v1: sdk }));

    const rendered = setupQuery(input.useHook, { services: { api: () => api, queryClient: () => queryClient } });
    await advanceBy(0);

    return { ...rendered, invalidateQueries };
  }
});
