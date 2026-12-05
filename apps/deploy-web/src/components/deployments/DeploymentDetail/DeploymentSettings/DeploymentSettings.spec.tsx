import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { DeploymentDto, LeaseDto } from "@src/types/deployment";
import { DEPENDENCIES, DeploymentSettings } from "./DeploymentSettings";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

describe(DeploymentSettings.name, () => {
  it("renders notifications and danger zone for an active signed-in deployment", () => {
    setup({ state: "active", isSignedIn: true });

    expect(screen.getByText("notifications:true")).toBeInTheDocument();
    expect(screen.getByText("danger-zone")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Danger zone" })).toBeInTheDocument();
  });

  it("offers a caller who only reads this deployment neither funding nor closing", () => {
    const { useCanManageDeployment } = setup({ isSignedIn: true, runtimeLimitHours: 4, canManage: false });

    expect(useCanManageDeployment).toHaveBeenCalledWith("1786440078202");
    expect(screen.queryByText("billing-section")).not.toBeInTheDocument();
    expect(screen.queryByText("danger-zone")).not.toBeInTheDocument();
    expect(screen.getByText("notifications:true")).toBeInTheDocument();
  });

  it("hides the danger zone when the deployment is closed", () => {
    setup({ state: "closed", isSignedIn: true });

    expect(screen.queryByText("danger-zone")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
  });

  it("disables notifications when the user is not signed in", () => {
    setup({ state: "active", isSignedIn: false });

    expect(screen.getByText("notifications:false")).toBeInTheDocument();
  });

  it("hides the billing section for an always-on deployment", () => {
    setup({ state: "active", isSignedIn: true });

    expect(screen.queryByText("billing-section")).not.toBeInTheDocument();
    expect(screen.queryByText("Billing")).not.toBeInTheDocument();
  });

  it("shows the billing section for a runtime-limited deployment", () => {
    setup({ state: "active", isSignedIn: true, runtimeLimitHours: 12 });

    expect(screen.getByText("billing-section")).toBeInTheDocument();
    expect(screen.getByText("Billing")).toBeInTheDocument();
  });

  it("keeps the billing section hidden until the deployment settings resolve", () => {
    setup({ state: "active", isSignedIn: true, isLoadingSettings: true });

    expect(screen.queryByText("billing-section")).not.toBeInTheDocument();
    expect(screen.queryByText("Billing")).not.toBeInTheDocument();
  });

  function setup(input: { state?: string; isSignedIn?: boolean; runtimeLimitHours?: number | null; isLoadingSettings?: boolean; canManage?: boolean }) {
    const useCanManageDeployment = vi.fn((_dseq: string) => ({ canManage: input.canManage ?? true, isLoading: false, isError: false, retry: vi.fn() }));
    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        user: input.isSignedIn ? mock<NonNullable<ReturnType<typeof DEPENDENCIES.useUser>["user"]>>({ userId: "u1" }) : undefined
      });
    const settings = Object.assign(mock<NonNullable<ReturnType<typeof DEPENDENCIES.useDeploymentSettingQuery>["data"]>>(), {
      runtimeLimitHours: input.runtimeLimitHours ?? null
    });
    const useDeploymentSettingQuery: typeof DEPENDENCIES.useDeploymentSettingQuery = () =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentSettingQuery>>(), { data: input.isLoadingSettings ? undefined : settings });
    const DeploymentBillingSection: typeof DEPENDENCIES.DeploymentBillingSection = vi.fn(() => <div>billing-section</div>);
    const DeploymentNotificationsSection: typeof DEPENDENCIES.DeploymentNotificationsSection = vi.fn(props => (
      <div>notifications:{String(props.isEnabled)}</div>
    ));
    const DeploymentDangerZone: typeof DEPENDENCIES.DeploymentDangerZone = vi.fn(() => <div>danger-zone</div>);

    render(
      <DeploymentSettings
        deployment={mock<DeploymentDto>({ dseq: "1786440078202", state: input.state ?? "active" })}
        leases={[mock<LeaseDto>({ id: "1", state: "active" })]}
        onDeploymentChange={vi.fn()}
        dependencies={MockComponents(DEPENDENCIES, {
          useUser,
          useDeploymentSettingQuery,
          DeploymentBillingSection,
          DeploymentNotificationsSection,
          DeploymentDangerZone,
          useCanManageDeployment
        })}
      />
    );

    return { useCanManageDeployment };
  }
});
