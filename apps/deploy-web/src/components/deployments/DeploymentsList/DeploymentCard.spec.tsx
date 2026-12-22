import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ResolvedDeploymentStatus } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { LeaseDto, ListedDeploymentDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import type { VisitEndpoint } from "../DeploymentDetail/DeploymentVisitControl/visitEndpoints";
import { DEPENDENCIES, DeploymentCard } from "./DeploymentCard";
import type { DeploymentReachability } from "./useDeploymentReachability";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildActivity } from "@tests/seeders/activity";
import { activityFeedOf } from "@tests/unit/activityFeed";
import { MockComponents } from "@tests/unit/mocks";

describe("DeploymentCard", () => {
  it("names the project the deployment is filed under", () => {
    const { DeploymentProjectChip } = setup({ deployment: { dseq: "100", projectId: "project-1" } });

    expect(DeploymentProjectChip.mock.lastCall?.[0]).toEqual({ projectId: "project-1" });
    expect(screen.getByText("project chip")).toBeInTheDocument();
  });

  it("names the provider of a deployment on the team's reservation, asking with the card's dseq and leases", () => {
    const leases = [mock<LeaseDto>({ provider: "akash1provider", state: "active" })];
    const { useDeploymentReservation } = setup({
      deployment: { dseq: "100" },
      leases,
      reservation: mock<TeamReservation>({ providerAddress: "akash1provider" }),
      providers: [mock<ApiProviderList>({ owner: "akash1provider", hostUri: "https://provider.example.com:8443" })]
    });

    expect(useDeploymentReservation).toHaveBeenCalledWith("100", leases);
    expect(screen.getByText("provider.example.com")).toBeInTheDocument();
  });

  it("shows no provider chip for a deployment off any reservation", () => {
    setup({ deployment: { dseq: "100" }, providers: [mock<ApiProviderList>({ owner: "akash1provider", hostUri: "https://provider.example.com:8443" })] });

    expect(screen.queryByText("provider.example.com")).not.toBeInTheDocument();
  });

  it("marks the git repository the deployment is built from", () => {
    const { DeploymentGitSource } = setup({ deployment: { dseq: "100" } });

    expect(DeploymentGitSource.mock.lastCall?.[0]).toEqual({ dseq: "100" });
    expect(screen.getByText("git source")).toBeInTheDocument();
  });

  it("leads with the deployment name linked to its detail page", () => {
    setup({ deployment: { dseq: "100", name: "acme-storefront" } });

    expect(screen.getByRole("link", { name: "acme-storefront" })).toHaveAttribute("href", "/deployments/100");
  });

  it("falls back to the dseq when the deployment has no local name", () => {
    setup({ deployment: { dseq: "100", name: "" } });

    expect(screen.getByRole("link", { name: "Deployment #100" })).toBeInTheDocument();
  });

  it("resolves the status through the hook the deployment page header shares, from the deployment, its leases and what its providers report", () => {
    const leases = [mock<LeaseDto>({ state: "active" })];
    const status: ResolvedDeploymentStatus = { label: "Spinning up", summaryLabel: "Spinning up", tone: "loading", isSpinningUp: true };
    const { DeploymentStatusBadge, useDeploymentStatus } = setup({ deployment: { dseq: "100" }, leases, reachability: { workload: "starting" }, status });

    expect(useDeploymentStatus).toHaveBeenCalledWith({ dseq: "100", state: "active", leases, workload: "starting" });
    expect(DeploymentStatusBadge).toHaveBeenCalledWith({ status, leases, isSummarized: true }, expect.anything());
  });

  it("shows a deployment whose lease is still being created as starting, as its page header does", () => {
    setup({ deployment: { dseq: "100" }, activities: [leaseCreation("pending")], isRenderingStatus: true });

    expect(screen.getByText("Starting")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("shows a deployment whose update is applied in the background as updating, as its page header does", () => {
    setup({
      deployment: { dseq: "100" },
      leases: [mock<LeaseDto>({ state: "active" })],
      activities: [buildActivity({ type: "deployment_update", status: "pending", meta: { dseq: "100" } })],
      isRenderingStatus: true
    });

    expect(screen.getByText("Updating")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("tells the endpoints view a deployment is spinning up, so it does not read as one without a provider", () => {
    const { DeploymentEndpoints } = setup({ deployment: { dseq: "100" }, status: { isSpinningUp: true } });

    expect(DeploymentEndpoints).toHaveBeenCalledWith(expect.objectContaining({ isSpinningUp: true }), expect.anything());
  });

  it("offers to choose a provider again in place of the endpoints once the lease failed", () => {
    const leases = [mock<LeaseDto>({ state: "active" })];
    const { DeploymentEndpoints, DeploymentRecoveryAction } = setup({
      deployment: { dseq: "100" },
      leases,
      status: { label: "Deploy failed", launch: { phase: "failed", providers: [], recovery: "send-again" } }
    });

    expect(DeploymentRecoveryAction).toHaveBeenCalledWith({ dseq: "100", recovery: "send-again", leases, isCompact: true }, expect.anything());
    expect(DeploymentEndpoints).not.toHaveBeenCalled();
  });

  it("keeps the endpoints in place of a way back for someone who cannot manage the deployment", () => {
    const { DeploymentEndpoints, DeploymentRecoveryAction } = setup({
      deployment: { dseq: "100" },
      canManage: false,
      status: { label: "Deploy failed", launch: { phase: "failed", providers: [], recovery: "choose-provider" } }
    });

    expect(DeploymentRecoveryAction).not.toHaveBeenCalled();
    expect(DeploymentEndpoints).toHaveBeenCalled();
  });

  it("hands the recovery action no leases before the deployment's leases have loaded", () => {
    const { DeploymentRecoveryAction } = setup({
      deployment: { dseq: "100" },
      reachability: { leases: undefined },
      status: { launch: { phase: "failed", providers: [], recovery: "choose-provider" } }
    });

    expect(DeploymentRecoveryAction).toHaveBeenCalledWith(expect.objectContaining({ recovery: "choose-provider", leases: [] }), expect.anything());
  });

  describe("reading the status the way the deployment page does", () => {
    it("shows the deployment as spinning up while a service of a live lease has no ready replica", () => {
      setup({ deployment: { dseq: "100" }, leases: [mock<LeaseDto>({ state: "active" })], reachability: { workload: "starting" }, isRenderingStatus: true });

      expect(screen.getByText("Spinning up")).toBeInTheDocument();
      expect(screen.queryByText("Running")).not.toBeInTheDocument();
    });

    it("shows the deployment as running once every service has a ready replica", () => {
      setup({ deployment: { dseq: "100" }, leases: [mock<LeaseDto>({ state: "active" })], reachability: { workload: "running" }, isRenderingStatus: true });

      expect(screen.getByText("Running")).toBeInTheDocument();
    });

    it("warns when a provider stops answering", () => {
      setup({ deployment: { dseq: "100" }, leases: [mock<LeaseDto>({ state: "active" })], reachability: { workload: "unreachable" }, isRenderingStatus: true });

      expect(screen.getByText("Provider not responding")).toBeInTheDocument();
      expect(screen.queryByText("Running")).not.toBeInTheDocument();
    });

    it("falls back to the chain state when the lease status is withheld from this token", () => {
      setup({ deployment: { dseq: "100" }, leases: [mock<LeaseDto>({ state: "active" })], reachability: { workload: undefined }, isRenderingStatus: true });

      expect(screen.getByText("Running")).toBeInTheDocument();
    });
  });

  it("passes the resolved reachability to the endpoints view", () => {
    const { DeploymentEndpoints } = setup({
      deployment: { dseq: "100" },
      reachability: { endpoints: [], isLoadingEndpoints: false, unreachableReason: "no-public-endpoint" }
    });

    expect(DeploymentEndpoints).toHaveBeenCalledWith(
      expect.objectContaining({ endpoints: [], isLoading: false, unreachableReason: "no-public-endpoint" }),
      expect.anything()
    );
  });

  it("keeps the endpoints out of the card until they are asked for", () => {
    const { DeploymentEndpointsPanel } = setup({ deployment: { dseq: "100" } });

    expect(DeploymentEndpointsPanel).not.toHaveBeenCalled();
  });

  it("opens the endpoints inside the card, which has no row to spill into", async () => {
    const { DeploymentEndpointsPanel } = setup({
      deployment: { dseq: "100" },
      reachability: { endpoints: [endpoint("one.example.com"), endpoint("two.example.com")] }
    });

    await userEvent.click(screen.getByRole("button", { name: "toggle endpoints" }));

    expect(DeploymentEndpointsPanel).toHaveBeenCalled();
  });

  it("closes the endpoints again on demand", async () => {
    setup({ deployment: { dseq: "100" }, reachability: { endpoints: [endpoint("one.example.com"), endpoint("two.example.com")] } });

    await userEvent.click(screen.getByRole("button", { name: "toggle endpoints" }));
    await userEvent.click(screen.getByRole("button", { name: "toggle endpoints" }));

    expect(screen.queryByText("endpoints panel")).not.toBeInTheDocument();
  });

  it("closes an open endpoint panel when a poll drops the card below two endpoints", async () => {
    const { rerenderWith } = setup({ deployment: { dseq: "100" }, reachability: { endpoints: [endpoint("one.example.com"), endpoint("two.example.com")] } });

    await userEvent.click(screen.getByRole("button", { name: "toggle endpoints" }));
    expect(screen.getByText("endpoints panel")).toBeInTheDocument();

    rerenderWith([endpoint("one.example.com")]);

    expect(screen.queryByText("endpoints panel")).not.toBeInTheDocument();
  });

  function endpoint(host: string): VisitEndpoint {
    return { serviceName: "web", host, port: 80, href: `http://${host}:80` };
  }

  it("summarises what the deployment uses", () => {
    const { DeploymentSpecSummary } = setup({ deployment: { dseq: "100" } });

    expect(DeploymentSpecSummary).toHaveBeenCalledWith(expect.objectContaining({ deployment: expect.objectContaining({ dseq: "100" }) }), expect.anything());
  });

  it("reports a shift-click so a range of cards can be selected at once", async () => {
    const { onSelect } = setup({ deployment: { dseq: "100", name: "acme" }, isSelectable: true });
    const user = userEvent.setup();

    await user.keyboard("{Shift>}");
    await user.click(screen.getByRole("checkbox", { name: "Select deployment acme" }));

    expect(onSelect).toHaveBeenCalledWith({ id: "100", isShiftPressed: true });
  });

  it("resolves reachability for this deployment against the provider list", () => {
    const { useDeploymentReachability, providers, deployment } = setup({ deployment: { dseq: "100" } });

    expect(useDeploymentReachability).toHaveBeenCalledWith({ deployment, providers });
  });

  it("reports a plain click as a non-range selection", async () => {
    const { onSelect } = setup({ deployment: { dseq: "100", name: "acme" }, isSelectable: true });

    await userEvent.click(screen.getByRole("checkbox", { name: "Select deployment acme" }));

    expect(onSelect).toHaveBeenCalledWith({ id: "100", isShiftPressed: false });
  });

  it("marks the checkbox for a deployment that is already selected", () => {
    setup({ deployment: { dseq: "100", name: "acme" }, isSelectable: true, isSelected: true });

    expect(screen.getByRole("checkbox", { name: "Select deployment acme" })).toBeChecked();
  });

  it("hands the actions menu the deployment and the refresh to run after a close", () => {
    const onDeploymentClosed = vi.fn();
    const { DeploymentActionsMenu, deployment } = setup({ deployment: { dseq: "100" }, onDeploymentClosed });

    expect(DeploymentActionsMenu).toHaveBeenCalledWith({ deployment, onDeploymentClosed, isClosing: false, canManage: true }, expect.anything());
  });

  it("tells the actions menu whether the caller may manage the deployment", () => {
    const { DeploymentActionsMenu } = setup({ deployment: { dseq: "100" }, canManage: false });

    expect(DeploymentActionsMenu).toHaveBeenCalledWith(expect.objectContaining({ canManage: false }), expect.anything());
  });

  it("lets the actions menu act when nothing says otherwise", () => {
    const { DeploymentActionsMenu } = setup({ deployment: { dseq: "100" } });

    expect(DeploymentActionsMenu).toHaveBeenCalledWith(expect.objectContaining({ canManage: true }), expect.anything());
  });

  describe("while the deployment's close runs in the background", () => {
    it("offers no selection, so it cannot join a bulk close", () => {
      setup({ deployment: { dseq: "100" }, isSelectable: true, isClosing: true });

      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    });

    it("tells the actions menu the deployment is closing", () => {
      const { DeploymentActionsMenu } = setup({ deployment: { dseq: "100" }, isClosing: true });

      expect(DeploymentActionsMenu).toHaveBeenCalledWith(expect.objectContaining({ isClosing: true }), expect.anything());
    });
  });

  it("offers no selection when the collection cannot be acted on in bulk", () => {
    setup({ deployment: { dseq: "100" } });

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("seats the deployment's own trial and interconnect badges beside the status", () => {
    const { DeploymentBadges, deployment } = setup({ deployment: { dseq: "100", name: "acme" } });

    expect(screen.getByText("badges").parentElement).toBe(screen.getByText("status").parentElement);
    expect(DeploymentBadges.mock.calls[0][0]).toEqual(expect.objectContaining({ deployment }));
  });

  function setup(input: {
    deployment: Partial<ListedDeploymentDto> & { dseq: string };
    leases?: LeaseDto[];
    reachability?: Partial<DeploymentReachability>;
    isSelectable?: boolean;
    isSelected?: boolean;
    isClosing?: boolean;
    status?: Partial<ResolvedDeploymentStatus>;
    onDeploymentClosed?: () => void;
    canManage?: boolean;
    isRenderingStatus?: boolean;
    activities?: Activity[];
    reservation?: TeamReservation;
    providers?: ApiProviderList[];
  }) {
    const leases = input.leases ?? [];
    let endpoints = input.reachability?.endpoints ?? [];
    const useDeploymentReachability = vi.fn<typeof DEPENDENCIES.useDeploymentReachability>(() => ({
      leases,
      isLoadingLeases: false,
      workload: undefined,
      isLoadingEndpoints: false,
      unreachableReason: null,
      ...input.reachability,
      endpoints
    }));

    const useDeploymentStatus = vi.fn<typeof DEPENDENCIES.useDeploymentStatus>(() => ({
      label: "Running",
      summaryLabel: "Running",
      tone: "running",
      ...input.status
    }));
    const DeploymentStatusBadge = vi.fn(() => <div>status</div>);
    const DeploymentRecoveryAction = vi.fn(() => <div>recovery</div>);
    const DeploymentEndpoints = vi.fn<typeof DEPENDENCIES.DeploymentEndpoints>(({ onToggleExpanded }) => (
      <button type="button" onClick={onToggleExpanded}>
        toggle endpoints
      </button>
    ));
    const DeploymentEndpointsPanel = vi.fn<typeof DEPENDENCIES.DeploymentEndpointsPanel>(() => <div>endpoints panel</div>);
    const DeploymentSpecSummary = vi.fn(() => <div>specs</div>);
    const DeploymentActionsMenu = vi.fn(() => <div>actions</div>);
    const DeploymentProjectChip = vi.fn<typeof DEPENDENCIES.DeploymentProjectChip>(() => <span>project chip</span>);
    const DeploymentGitSource = vi.fn<typeof DEPENDENCIES.DeploymentGitSource>(() => <span>git source</span>);
    const DeploymentBadges = vi.fn<typeof DEPENDENCIES.DeploymentBadges>(() => <div>badges</div>);
    const providers = input.providers ?? [];
    const useDeploymentReservation = vi.fn<typeof DEPENDENCIES.useDeploymentReservation>(() =>
      input.reservation ? { reservation: input.reservation, gpuCount: 8 } : undefined
    );
    const onSelect = vi.fn();
    const deployment = { state: "active", cpuAmount: 1, memoryAmount: 1, storageAmount: 1, ...input.deployment } as ListedDeploymentDto;

    const renderCard = () => (
      <DeploymentCard
        deployment={deployment}
        providers={providers}
        isSelectable={input.isSelectable}
        isSelected={input.isSelected}
        isClosing={input.isClosing}
        canManage={input.canManage}
        onSelect={onSelect}
        onDeploymentClosed={input.onDeploymentClosed}
        dependencies={MockComponents(DEPENDENCIES, {
          useDeploymentReachability,
          useDeploymentReservation,
          useDeploymentStatus: input.isRenderingStatus
            ? params => DEPENDENCIES.useDeploymentStatus({ ...params, dependencies: activityFeedOf(input.activities ?? []) })
            : useDeploymentStatus,
          DeploymentStatusBadge: input.isRenderingStatus ? DEPENDENCIES.DeploymentStatusBadge : DeploymentStatusBadge,
          DeploymentRecoveryAction,
          DeploymentEndpoints,
          DeploymentEndpointsPanel,
          DeploymentSpecSummary,
          DeploymentActionsMenu,
          DeploymentProjectChip,
          DeploymentGitSource,
          DeploymentBadges
        })}
      />
    );

    const { rerender } = render(renderCard());

    return {
      onSelect,
      rerenderWith(next: VisitEndpoint[]) {
        endpoints = next;
        rerender(renderCard());
      },
      DeploymentStatusBadge,
      DeploymentRecoveryAction,
      DeploymentEndpoints,
      DeploymentEndpointsPanel,
      DeploymentSpecSummary,
      DeploymentActionsMenu,
      DeploymentProjectChip,
      DeploymentGitSource,
      DeploymentBadges,
      useDeploymentReachability,
      useDeploymentStatus,
      useDeploymentReservation,
      providers,
      deployment
    };
  }
});

function leaseCreation(status: Activity["status"]) {
  return buildActivity({ type: "lease_create", status, meta: { dseq: "100", providers: ["akash1provider"] } });
}
