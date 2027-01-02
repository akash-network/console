import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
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

  it.each([true, false])("shows failover, telling it whether the caller manages the deployment: %s", canManage => {
    const { DeploymentFailoverSection, onDeploymentChange } = setup({ isSignedIn: true, canManage });

    expect(DeploymentFailoverSection.mock.lastCall?.[0]).toMatchObject({ dseq: "1786440078202", canManage, onDeploymentChange });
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

  describe("for a deployment on the team's reservation", () => {
    it("shows the reservation in billing, without a runtime limit of its own, asking with the deployment's dseq and leases", () => {
      const { useDeploymentReservation, ReservedDeploymentBilling, leases } = setup({ isSignedIn: true, reservation: RESERVATION });

      expect(useDeploymentReservation).toHaveBeenCalledWith("1786440078202", leases);
      expect(screen.getByText("Billing")).toBeInTheDocument();
      expect(screen.getByText("reserved-billing")).toBeInTheDocument();
      expect(screen.queryByText("billing-section")).not.toBeInTheDocument();
      expect(ReservedDeploymentBilling.mock.lastCall?.[0]).toEqual({ reservation: RESERVATION, gpuCount: 6, runtimeLimitHours: null });
    });

    it("keeps the runtime limit section under the reservation when the deployment has a limit set", () => {
      const { ReservedDeploymentBilling } = setup({ isSignedIn: true, reservation: RESERVATION, runtimeLimitHours: 12 });

      expect(screen.getByText("reserved-billing")).toBeInTheDocument();
      expect(screen.getByText("billing-section")).toBeInTheDocument();
      expect(ReservedDeploymentBilling.mock.lastCall?.[0]).toMatchObject({ runtimeLimitHours: 12 });
    });

    it("hands the reservation to notifications and the reserved GPUs to the danger zone", () => {
      const { DeploymentNotificationsSection, DeploymentDangerZone } = setup({ isSignedIn: true, reservation: RESERVATION });

      expect(DeploymentNotificationsSection.mock.lastCall?.[0]).toMatchObject({ isReserved: true });
      expect(DeploymentDangerZone.mock.lastCall?.[0]).toMatchObject({ reservedGpus: "6 H100s" });
    });

    it("says the deployment has no runtime limit only once its settings have loaded without one", () => {
      setup({ isSignedIn: true, reservation: RESERVATION, isLoadingSettings: true, ReservedDeploymentBilling: DEPENDENCIES.ReservedDeploymentBilling });
      expect(screen.getByText("Included in your reservation")).toBeInTheDocument();
      expect(screen.queryByText("Runtime limit")).not.toBeInTheDocument();
    });

    it("says nothing about the runtime limit when the settings hold a limit of zero hours", () => {
      setup({ isSignedIn: true, reservation: RESERVATION, runtimeLimitHours: 0, ReservedDeploymentBilling: DEPENDENCIES.ReservedDeploymentBilling });
      expect(screen.queryByText(/None\. It keeps running/)).not.toBeInTheDocument();
    });

    it("shows a caller who only reads the deployment no billing", () => {
      setup({ isSignedIn: true, reservation: RESERVATION, canManage: false });

      expect(screen.queryByText("Billing")).not.toBeInTheDocument();
      expect(screen.queryByText("reserved-billing")).not.toBeInTheDocument();
    });
  });

  it("passes nothing about reservations to the sections of a deployment off any reservation", () => {
    const { DeploymentNotificationsSection, DeploymentDangerZone } = setup({ isSignedIn: true });

    expect(screen.queryByText("reserved-billing")).not.toBeInTheDocument();
    expect(DeploymentNotificationsSection.mock.lastCall?.[0]).toMatchObject({ isReserved: false });
    expect(DeploymentDangerZone.mock.lastCall?.[0]).toMatchObject({ reservedGpus: undefined });
  });

  function setup(input: {
    state?: string;
    isSignedIn?: boolean;
    runtimeLimitHours?: number | null;
    isLoadingSettings?: boolean;
    canManage?: boolean;
    reservation?: TeamReservation;
    ReservedDeploymentBilling?: typeof DEPENDENCIES.ReservedDeploymentBilling;
  }) {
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
    const ReservedDeploymentBilling = vi.fn<typeof DEPENDENCIES.ReservedDeploymentBilling>(
      input.ReservedDeploymentBilling ?? (() => <div>reserved-billing</div>)
    );
    const useDeploymentReservation = vi.fn<typeof DEPENDENCIES.useDeploymentReservation>(() =>
      input.reservation ? { reservation: input.reservation, gpuCount: 6 } : undefined
    );
    const DeploymentNotificationsSection = vi.fn<typeof DEPENDENCIES.DeploymentNotificationsSection>(props => (
      <div>notifications:{String(props.isEnabled)}</div>
    ));
    const DeploymentFailoverSection = vi.fn<typeof DEPENDENCIES.DeploymentFailoverSection>(() => null);
    const DeploymentDangerZone = vi.fn<typeof DEPENDENCIES.DeploymentDangerZone>(() => <div>danger-zone</div>);
    const leases = [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active", gpuAmount: 6 })];
    const onDeploymentChange = vi.fn();

    render(
      <DeploymentSettings
        deployment={mock<DeploymentDto>({ dseq: "1786440078202", state: input.state ?? "active" })}
        leases={leases}
        onDeploymentChange={onDeploymentChange}
        dependencies={MockComponents(DEPENDENCIES, {
          useUser,
          useDeploymentSettingQuery,
          DeploymentBillingSection,
          ReservedDeploymentBilling,
          useDeploymentReservation,
          DeploymentNotificationsSection,
          DeploymentFailoverSection,
          DeploymentDangerZone,
          useCanManageDeployment
        })}
      />
    );

    return {
      onDeploymentChange,
      DeploymentFailoverSection,
      useCanManageDeployment,
      useDeploymentReservation,
      ReservedDeploymentBilling,
      DeploymentNotificationsSection,
      DeploymentDangerZone,
      leases
    };
  }
});

const RESERVATION: TeamReservation = {
  id: "reservation-1",
  providerAddress: "akash1provider",
  gpuModel: "H100",
  gpuCount: 32,
  startsAt: "2026-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};
