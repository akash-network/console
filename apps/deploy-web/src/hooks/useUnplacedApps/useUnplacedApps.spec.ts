import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { App } from "@src/components/apps/appBuild/appBuild";
import type { DEPENDENCIES } from "./useUnplacedApps";
import { useUnplacedApps } from "./useUnplacedApps";

import { renderHook } from "@testing-library/react";
import { buildApp } from "@tests/seeders/app";

describe(useUnplacedApps.name, () => {
  it("returns every App that has no deployment of its own yet", () => {
    const outsideAnyProject = buildApp({ projectId: null, productionDeploymentId: null });
    const inProject = buildApp({ projectId: "project-1", productionDeploymentId: null });
    const { result } = setup({ apps: [outsideAnyProject, buildApp({ productionDeploymentId: "1234567" }), inProject] });

    expect(result.current).toEqual([outsideAnyProject, inProject]);
  });

  it("returns only the unplaced Apps of the project it is given", () => {
    const inProject = buildApp({ projectId: "project-1", productionDeploymentId: null });
    const { result } = setup({
      projectId: "project-1",
      apps: [
        buildApp({ projectId: "project-2", productionDeploymentId: null }),
        inProject,
        buildApp({ projectId: null, productionDeploymentId: null }),
        buildApp({ projectId: "project-1", productionDeploymentId: "1234567" })
      ]
    });

    expect(result.current).toEqual([inProject]);
  });

  it("returns no App while the Apps have not loaded", () => {
    const { result } = setup({ apps: undefined });

    expect(result.current).toEqual([]);
  });

  it("asks for the Apps behind the git deployments flag", () => {
    const { useFlag, useAppsQuery } = setup({ apps: [] });

    expect(useFlag).toHaveBeenCalledWith("git_deployments");
    expect(useAppsQuery).toHaveBeenCalledWith({ enabled: true });
  });

  it("neither asks for the Apps nor returns any while git deployments are off", () => {
    const { result, useAppsQuery } = setup({ apps: [buildApp({ productionDeploymentId: null })], isEnabled: false });

    expect(useAppsQuery).toHaveBeenCalledWith({ enabled: false });
    expect(result.current).toEqual([]);
  });

  function setup(input: { apps: App[] | undefined; projectId?: string; isEnabled?: boolean }) {
    const useFlag = vi.fn<typeof DEPENDENCIES.useFlag>(() => input.isEnabled ?? true);
    const useAppsQuery = vi.fn<typeof DEPENDENCIES.useAppsQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppsQuery>>(), { data: input.apps })
    );

    const { result } = renderHook(() => useUnplacedApps({ projectId: input.projectId }, { useFlag, useAppsQuery }));

    return { result, useFlag, useAppsQuery };
  }
});
