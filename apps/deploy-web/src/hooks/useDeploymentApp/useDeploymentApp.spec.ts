import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { App } from "@src/components/apps/appBuild/appBuild";
import type { DEPENDENCIES } from "./useDeploymentApp";
import { useDeploymentApp } from "./useDeploymentApp";

import { renderHook } from "@testing-library/react";
import { buildApp } from "@tests/seeders/app";

describe(useDeploymentApp.name, () => {
  it("finds the App whose production runs as the deployment", () => {
    const app = buildApp({ productionDeploymentId: "1234567" });
    const { result } = setup({ dseq: "1234567", apps: [buildApp({ productionDeploymentId: "7654321" }), app, buildApp({ productionDeploymentId: null })] });

    expect(result.current).toBe(app);
  });

  it("finds no App for a deployment that is not built from a Git repository", () => {
    const { result } = setup({ dseq: "1234567", apps: [buildApp({ productionDeploymentId: "7654321" }), buildApp({ productionDeploymentId: null })] });

    expect(result.current).toBeUndefined();
  });

  it("finds no App while the Apps have not loaded", () => {
    const { result } = setup({ dseq: "1234567", apps: undefined });

    expect(result.current).toBeUndefined();
  });

  it("asks for the Apps behind the git deployments flag", () => {
    const { useFlag, useAppsQuery } = setup({ dseq: "1234567", apps: [] });

    expect(useFlag).toHaveBeenCalledWith("git_deployments");
    expect(useAppsQuery).toHaveBeenCalledWith({ enabled: true });
  });

  it("neither asks for the Apps nor finds one while git deployments are off", () => {
    const { result, useAppsQuery } = setup({ dseq: "1234567", apps: [buildApp({ productionDeploymentId: "1234567" })], isEnabled: false });

    expect(useAppsQuery).toHaveBeenCalledWith({ enabled: false });
    expect(result.current).toBeUndefined();
  });

  function setup(input: { dseq: string; apps: App[] | undefined; isEnabled?: boolean }) {
    const useFlag = vi.fn<typeof DEPENDENCIES.useFlag>(() => input.isEnabled ?? true);
    const useAppsQuery = vi.fn<typeof DEPENDENCIES.useAppsQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppsQuery>>(), { data: input.apps })
    );

    const { result } = renderHook(() => useDeploymentApp(input.dseq, { useFlag, useAppsQuery }));

    return { result, useFlag, useAppsQuery };
  }
});
