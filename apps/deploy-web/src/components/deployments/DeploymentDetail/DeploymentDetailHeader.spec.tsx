import type { ReactNode } from "react";
import type { ConsoleCloseReason } from "@akashnetwork/http-sdk";
import { TooltipProvider } from "@akashnetwork/ui/components";
import type { AxiosResponse } from "axios";
import { AxiosError } from "axios";
import yaml from "js-yaml";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import { type DeploymentLaunch, useDeploymentStatus } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import type { ProviderTokenMode, UseProviderCredentialsResult } from "@src/hooks/useProviderCredentials/useProviderCredentials";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";
import type { LeaseServiceStatus, LeaseStatusDto } from "@src/queries/useLeaseQuery";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { DeploymentDto, DeploymentGroup, LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { ASK_ABOUT_DEPLOYMENT_QUESTION, DEPENDENCIES, DeploymentDetailHeader, diagnoseQuestionOf } from "./DeploymentDetailHeader";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildActivity } from "@tests/seeders/activity";
import { activityFeedOf } from "@tests/unit/activityFeed";
import { MockComponents } from "@tests/unit/mocks";

describe(DeploymentDetailHeader.name, () => {
  it("leads back to the project the deployment is filed under", () => {
    const DeploymentProjectBreadcrumb = vi.fn<typeof DEPENDENCIES.DeploymentProjectBreadcrumb>(() => <nav>breadcrumb</nav>);
    setup({ dependencies: { DeploymentProjectBreadcrumb } });

    expect(DeploymentProjectBreadcrumb.mock.lastCall?.[0]).toEqual({ dseq: "1786440078202" });
    expect(screen.getByText("breadcrumb")).toBeInTheDocument();
  });

  it("titles the hardware with the reservation the deployment runs on, asking with its dseq and leases", () => {
    const useDeploymentReservation = vi.fn(() => ({ reservation: mock<TeamReservation>({ gpuCount: 32, gpuModel: "H100" }), gpuCount: 8 }));
    const leases = [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })];
    setup({ leases, dependencies: { useDeploymentReservation } });

    expect(screen.getByText("HARDWARE · ON 32× H100")).toBeInTheDocument();
    expect(screen.getByText("Included in the reservation")).toBeInTheDocument();
    expect(screen.getByText("Preview data")).toBeInTheDocument();
    expect(useDeploymentReservation).toHaveBeenCalledWith("1786440078202", leases);
  });

  it("titles no hardware and shows no included cost for a deployment off any reservation", () => {
    setup({});

    expect(screen.queryByText(/^HARDWARE/)).not.toBeInTheDocument();
    expect(screen.queryByText("Included in the reservation")).not.toBeInTheDocument();
    expect(screen.queryByText("Preview data")).not.toBeInTheDocument();
  });

  it("names who deployed it", () => {
    const DeploymentCreatedBy = vi.fn<typeof DEPENDENCIES.DeploymentCreatedBy>(() => <p>deployed-by</p>);
    setup({ dependencies: { DeploymentCreatedBy } });

    expect(DeploymentCreatedBy.mock.lastCall?.[0]).toEqual({ dseq: "1786440078202" });
    expect(screen.getByText("deployed-by")).toBeInTheDocument();
  });

  it("names the template it was created from", () => {
    const DeploymentTemplateSource = vi.fn<typeof DEPENDENCIES.DeploymentTemplateSource>(() => <p>from-template</p>);
    setup({ dependencies: { DeploymentTemplateSource } });

    expect(DeploymentTemplateSource.mock.lastCall?.[0]).toEqual({ dseq: "1786440078202" });
    expect(screen.getByText("from-template")).toBeInTheDocument();
  });

  it("offers to ask the assistant about the deployment", () => {
    const AskAssistantButton = vi.fn<typeof DEPENDENCIES.AskAssistantButton>(() => null);
    setup({ dependencies: { AskAssistantButton } });

    expect(AskAssistantButton.mock.lastCall?.[0]).toEqual({
      dseq: "1786440078202",
      question: ASK_ABOUT_DEPLOYMENT_QUESTION,
      label: "Ask Sidekick",
      variant: "outline",
      size: "md"
    });
  });

  it("offers to diagnose a deployment whose status is a warning, asking about that status at once", () => {
    const AskAssistantButton = vi.fn<typeof DEPENDENCIES.AskAssistantButton>(() => null);
    const useDeploymentStatus = vi.fn<typeof DEPENDENCIES.useDeploymentStatus>(() => ({
      label: "Closed by Console",
      summaryLabel: "Closed by Console",
      tone: "warning",
      reason: "No provider bid on it"
    }));
    setup({ dependencies: { AskAssistantButton, useDeploymentStatus } });

    expect(AskAssistantButton.mock.lastCall?.[0]).toEqual({
      dseq: "1786440078202",
      question: 'This deployment shows "Closed by Console" (No provider bid on it). What went wrong, and how do I fix it?',
      label: "Diagnose with Sidekick",
      variant: "default",
      size: "md",
      sendsQuestion: true
    });
  });

  it("names the status alone when it has no reason", () => {
    expect(diagnoseQuestionOf({ label: "Provider not responding" })).toBe(
      'This deployment shows "Provider not responding". What went wrong, and how do I fix it?'
    );
  });

  it("names the error of a failed launch", () => {
    const launch: DeploymentLaunch = { phase: "failed", providers: [], recovery: "deploy-again", reason: "Not sent." };

    expect(diagnoseQuestionOf({ label: "Deploy failed", launch })).toBe(
      'This deployment shows "Deploy failed" (Not sent.). What went wrong, and how do I fix it?'
    );
  });

  it("leaves out the launch of a deployment that is still launching", () => {
    expect(diagnoseQuestionOf({ label: "Finding a provider", launch: { phase: "finding-provider", providers: [] } })).toBe(
      'This deployment shows "Finding a provider". What went wrong, and how do I fix it?'
    );
  });

  it("counts the services of every placement, not just the one whose status is loaded", () => {
    setup({
      definitionSdl: yaml.dump({
        services: { web: {}, api: {}, worker: {} },
        deployment: { web: { "dcloud-us": {} }, api: { "dcloud-us": {} }, worker: { "dcloud-eu": {} } }
      }),
      leases: [buildLeaseInPlacement("1", "dcloud-us"), buildLeaseInPlacement("2", "dcloud-eu")]
    });

    expect(screen.getByText("3")).toBeInTheDocument();
  });

  it("recounts the services when the definition lands after the first paint", () => {
    const { resolveDefinitionWith } = setup({ definitionSource: "resolving", leases: [buildLeaseInPlacement("1", "dcloud-us")] });

    resolveDefinitionWith(
      yaml.dump({
        services: { web: {}, api: {}, worker: {} },
        deployment: { web: { "dcloud-us": {} }, api: { "dcloud-us": {} }, worker: { "dcloud-us": {} } }
      })
    );

    expect(screen.queryByTestId("services-count-skeleton")).not.toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });

  it("falls back to the placement count when no manifest is stored locally", () => {
    setup({
      definitionSdl: null,
      leases: [buildLeaseInPlacement("1", "dcloud-us"), buildLeaseInPlacement("2", "dcloud-eu"), buildLeaseInPlacement("3", "dcloud-ap")]
    });

    expect(screen.getByText("3")).toBeInTheDocument();
  });

  it("shows the resolved deployment name", () => {
    setup({ name: "My Storefront" });

    expect(screen.getByText("My Storefront")).toBeInTheDocument();
  });

  it("falls back to a generated name when neither the api nor this browser holds one", () => {
    setup({ name: null });

    expect(screen.getByText("Deployment #1786440078202")).toBeInTheDocument();
  });

  it("shows the running status badge when the deployment is active", () => {
    setup({});

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("shows the deployment as closing while its close runs in the background", () => {
    setup({ activities: [buildActivity({ type: "deployment_close", status: "pending", meta: { dseq: "1786440078202" } })] });

    expect(screen.getByText("Closing")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("shows the deployment as updating while its update is applied in the background", () => {
    setup({ activities: [buildActivity({ type: "deployment_update", status: "pending", meta: { dseq: "1786440078202" } })] });

    expect(screen.getByText("Updating")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("keeps showing the deployment as running while only other deployments are updating", () => {
    setup({ activities: [buildActivity({ type: "deployment_update", status: "pending", meta: { dseq: "42" } })] });

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("keeps showing the deployment as running while only other deployments are closing", () => {
    setup({ activities: [buildActivity({ type: "deployment_close", status: "pending", meta: { dseq: "42" } })] });

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("shows the deployment as starting while its lease is still being created, as its card does", () => {
    setup({
      leases: [],
      activities: [buildActivity({ type: "lease_create", status: "pending", meta: { dseq: "1786440078202", providers: ["akash1provider"] } })]
    });

    expect(screen.getByText("Starting")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("shows the deployment as spinning up while a service of a live lease has no ready replica", () => {
    setup({ availableReplicasByService: { web: 1, worker: 0 } });

    expect(screen.getByText("Spinning up")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("shows the deployment as loading rather than running until its provider has reported", () => {
    setup({ availableReplicasByService: null });

    expect(screen.getByText("Loading")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("warns when the provider of a live lease stops answering", () => {
    const outage = new AxiosError("Service Unavailable", "503", undefined, undefined, mock<AxiosResponse>({ status: 503 }));
    setup({ availableReplicasByService: null, statusError: outage });

    expect(screen.getByText("Provider not responding")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("falls back to the chain state rather than loading forever when status is not available with view-only access", () => {
    setup({ availableReplicasByService: null, tokenMode: "view-only" });

    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
  });

  it("falls back to the chain state when the status token was refused", () => {
    const refusal = new AxiosError("Forbidden", "403", undefined, undefined, mock<AxiosResponse>({ status: 403 }));
    setup({ availableReplicasByService: null, tokenMode: "per-deployment", statusError: refusal });

    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
  });

  it("resolves its status through the hook the deployments list shares, from what the providers report", () => {
    const useDeploymentStatus = vi.fn<typeof DEPENDENCIES.useDeploymentStatus>(() => ({
      label: "Deploy failed",
      summaryLabel: "Deploy failed",
      tone: "warning"
    }));
    const leases = [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })];
    setup({ leases, availableReplicasByService: { web: 0 }, dependencies: { useDeploymentStatus } });

    expect(useDeploymentStatus).toHaveBeenCalledWith({ dseq: "1786440078202", state: "active", leases, workload: "starting", consoleCloseReason: null });
    expect(screen.getByText("Deploy failed")).toBeInTheDocument();
  });

  it("says Console closed the deployment, and why, when its settings say Console closed it", () => {
    setup({
      state: "closed",
      leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "closed", reason: "lease_closed_owner" })],
      consoleCloseReason: "runtime_limit_reached"
    });

    expect(screen.getByText("Closed by Console")).toBeInTheDocument();
    expect(screen.getByText("It reached its runtime limit.")).toBeInTheDocument();
    expect(screen.queryByText("Closed by you")).not.toBeInTheDocument();
  });

  it("keeps saying the owner closed a deployment Console holds no settings for", () => {
    setup({
      state: "closed",
      leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "closed", reason: "lease_closed_owner" })],
      hasSettings: false
    });

    expect(screen.getByText("Closed by you")).toBeInTheDocument();
  });

  it("keeps saying the owner closed a deployment whose settings name no Console close", () => {
    setup({ state: "closed", leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "closed", reason: "lease_closed_owner" })] });

    expect(screen.getByText("Closed by you")).toBeInTheDocument();
    expect(screen.queryByText("Closed by Console")).not.toBeInTheDocument();
  });

  it("asks the provider of each live lease what is running on it", () => {
    const liveLease = mock<LeaseDto>({ id: "1", provider: "akash1live", state: "active" });
    const liveLeaseProvider = mock<ApiProviderList>({ owner: "akash1live" });
    const { useLeaseStatuses } = setup({
      leases: [liveLease, mock<LeaseDto>({ id: "2", provider: "akash1gone", state: "closed" })],
      providers: [mock<ApiProviderList>({ owner: "akash1gone" }), liveLeaseProvider]
    });

    expect(useLeaseStatuses).toHaveBeenCalledWith([{ lease: liveLease, provider: liveLeaseProvider }], { refetchInterval: 30_000 });
  });

  it("opens the rename flow when the edit-name button is clicked", async () => {
    const { changeDeploymentName } = setup({});

    await userEvent.click(screen.getByRole("button", { name: "Edit deployment name" }));

    expect(changeDeploymentName).toHaveBeenCalledWith("1786440078202");
  });

  it("offers no rename on a deployment the caller only views", () => {
    const useCanManageDeployment = vi.fn(() => ({ canManage: false, isLoading: false, isError: false, retry: vi.fn() }));
    setup({ dependencies: { useCanManageDeployment } });

    expect(screen.queryByRole("button", { name: "Edit deployment name" })).not.toBeInTheDocument();
    expect(useCanManageDeployment).toHaveBeenCalledWith("1786440078202");
  });

  it("shows the limit alone, with no meter, before the countdown is anchored to a lease", () => {
    setup({ runtimeLimitHours: 12 });

    expect(screen.getByText("RUNTIME LIMIT")).toBeInTheDocument();
    expect(screen.getByText("12h")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("keeps the remaining time and the limit it is measured against apart, rather than in one string", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));

    try {
      setup({ runtimeLimitHours: 12, runtimeEndsAt: "2026-08-21T14:00:00.000Z" });

      expect(screen.getByText("2h left")).toBeInTheDocument();
      expect(screen.getByText("12h")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "2h of 12h left");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the remaining time and its meter draining as time passes, without any query refetch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));

    try {
      setup({ runtimeLimitHours: 12, runtimeEndsAt: "2026-08-21T14:00:00.000Z" });

      expect(screen.getByText("2h left")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "17");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
      });
      expect(screen.getByText("59m left")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "8");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      });
      expect(screen.getByText("Limit reached")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads as ended, with no meter, once the deployment is closed with time still on its limit", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));

    try {
      setup({ state: "closed", runtimeLimitHours: 12, runtimeEndsAt: "2026-08-21T14:00:00.000Z" });

      expect(screen.getByText("Runtime ended")).toBeInTheDocument();
      expect(screen.getByText("12h")).toBeInTheDocument();
      expect(screen.queryByText("2h left")).not.toBeInTheDocument();
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads as ended once every lease is closed, before the deployment itself is", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));

    try {
      setup({
        runtimeLimitHours: 12,
        runtimeEndsAt: "2026-08-21T14:00:00.000Z",
        leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "closed", reason: undefined })]
      });

      expect(screen.getByText("Runtime ended")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps counting down while the lease list is still loading, so an active deployment never flashes as ended", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));

    try {
      setup({ runtimeLimitHours: 12, runtimeEndsAt: "2026-08-21T14:00:00.000Z", leases: null });

      expect(screen.getByText("2h left")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the runtime limit tile when the deployment has none", () => {
    setup({});

    expect(screen.queryByText("RUNTIME LIMIT")).not.toBeInTheDocument();
  });

  it("passes every lease and provider to the visit control", () => {
    const DeploymentVisitControl = vi.fn(() => <div>visit</div>);
    const leases = [buildLeaseInPlacement("1", "dcloud-us"), buildLeaseInPlacement("2", "dcloud-eu")];
    const providers = [mock<ApiProviderList>({ owner: "akash1provider" })];
    setup({ leases, providers, dependencies: { DeploymentVisitControl } });

    expect(DeploymentVisitControl).toHaveBeenCalledWith(expect.objectContaining({ leases, providers }), {});
  });

  it("passes no leases to the visit control while leases are unknown", () => {
    const DeploymentVisitControl = vi.fn(() => <div>visit</div>);
    setup({ leases: null, dependencies: { DeploymentVisitControl } });

    expect(DeploymentVisitControl).toHaveBeenCalledWith(expect.objectContaining({ leases: [] }), {});
  });

  it("shows the trial badge when the wallet is trialing", () => {
    setup({ isTrialing: true });

    expect(screen.getByText("trial-badge")).toBeInTheDocument();
  });

  it("places the trial badge in the summary's top row rather than beside the status badges", () => {
    setup({ isTrialing: true });

    expect(screen.getByText("trial-badge").parentElement?.parentElement).toHaveTextContent("TOTAL SERVICES");
    expect(screen.getByText("tee-badge").parentElement).not.toHaveTextContent("trial-badge");
  });

  it("hides the trial badge when the wallet is not trialing", () => {
    setup({ isTrialing: false });

    expect(screen.queryByText("trial-badge")).not.toBeInTheDocument();
  });

  it("shows the confidential compute and gpu interconnect badges for the declared groups", () => {
    setup({});

    expect(screen.getByText("tee-badge")).toBeInTheDocument();
    expect(screen.getByText("interconnect-badge")).toBeInTheDocument();
  });

  it("prices the deployment hourly when a live lease is running on GPU", () => {
    const { CostRate } = setup({
      leases: [buildPricedLease({ state: "active", amount: "4000", gpuAmount: 2 })]
    });

    expect(CostRate).toHaveBeenCalledWith(expect.objectContaining({ perBlockUDenom: 4000, gpuCount: 2 }), {});
  });

  it("hangs the cost breakdown tooltip off the COST label rather than the value", () => {
    const { CostRate, CostBreakdownTooltip } = setup({
      leases: [buildPricedLease({ state: "active", amount: "4000", gpuAmount: 2 })]
    });

    expect(screen.getByText("COST").parentElement).toHaveTextContent("cost-tooltip");
    expect(screen.getByText("COST").parentElement?.querySelector("svg")).toBeInTheDocument();
    expect(CostBreakdownTooltip).toHaveBeenCalledWith(expect.objectContaining({ perBlockUDenom: 4000, gpuCount: 2 }), {});
    expect(CostRate).toHaveBeenCalledWith(expect.objectContaining({ hideBreakdownTooltip: true }), {});
  });

  it("leaves closed leases out of the cost, so a partly torn-down deployment doesn't over-report", () => {
    const { CostRate } = setup({
      leases: [buildPricedLease({ state: "active", amount: "4000", gpuAmount: 1 }), buildPricedLease({ state: "closed", amount: "9000", gpuAmount: 1 })]
    });

    expect(CostRate).toHaveBeenCalledWith(expect.objectContaining({ perBlockUDenom: 4000, gpuCount: 1 }), {});
  });

  it("shows no cost and no breakdown tooltip when every lease is closed", () => {
    const { CostRate, CostBreakdownTooltip } = setup({ leases: [buildPricedLease({ state: "closed", amount: "9000", gpuAmount: 1 })] });

    expect(CostRate).not.toHaveBeenCalled();
    expect(CostBreakdownTooltip).not.toHaveBeenCalled();
  });

  it("keeps redeploy off the header now that it lives on the update tab", () => {
    setup({ definitionSdl: "version: '2.0'" });

    expect(screen.queryByRole("button", { name: "Redeploy" })).not.toBeInTheDocument();
  });

  it("shows the gpu count and model in the summary", () => {
    setup({ gpuAmount: 1, groups: [buildGroupRequestingGpu("h100")] });

    expect(screen.getByText("GPU").parentElement).toHaveTextContent("1× H100");
  });

  it("offers the whole gpu label on hover", async () => {
    setup({ gpuAmount: 1, groups: [buildGroupRequestingGpu("h100")] });

    await userEvent.hover(screen.getByText("H100"));

    expect(await screen.findByRole("tooltip")).toHaveTextContent("1× H100");
  });

  it("holds the gpu model's place while the reading loads", () => {
    setup({ gpuAmount: 1, isLoadingLeaseGpus: true });

    expect(screen.getByTestId("gpu-model-skeleton")).toBeInTheDocument();
  });

  it("shows an em dash for gpu when the deployment has none", () => {
    setup({ gpuAmount: 0 });

    expect(screen.getByText("GPU").parentElement).toHaveTextContent("—");
  });

  function buildPricedLease(input: { state: string; amount: string; gpuAmount: number }) {
    return mock<LeaseDto>({
      id: input.amount,
      provider: "akash1provider",
      state: input.state,
      reason: "lease_closed_owner",
      gpuAmount: input.gpuAmount,
      price: { denom: "uact", amount: input.amount }
    });
  }

  function buildGroupRequestingGpu(model: string) {
    return mock<DeploymentGroup>({
      group_spec: { resources: [{ resource: { gpu: { attributes: [{ key: `vendor/nvidia/model/${model}`, value: "true" }] } } }] }
    } as Partial<DeploymentGroup>);
  }

  function buildLeaseInPlacement(id: string, placementName: string) {
    return mock<LeaseDto>({
      id,
      provider: "akash1provider",
      state: "active",
      group: mock<DeploymentGroup>({ group_spec: { name: placementName } } as Partial<DeploymentGroup>)
    });
  }

  it("holds a skeleton for the service count until the definition resolves", () => {
    setup({ definitionSource: "resolving" });

    expect(screen.getByTestId("services-count-skeleton")).toBeInTheDocument();
  });

  function setup(input: {
    runtimeLimitHours?: number | null;
    runtimeEndsAt?: string | null;
    consoleCloseReason?: ConsoleCloseReason;
    hasSettings?: boolean;
    name?: string | null;
    isTrialing?: boolean;
    definitionSdl?: string | null;
    definitionSource?: DeploymentDefinition["source"];
    state?: string;
    leases?: LeaseDto[] | null;
    providers?: ApiProviderList[];
    gpuAmount?: number;
    groups?: DeploymentGroup[];
    isLoadingLeaseGpus?: boolean;
    activities?: Activity[];
    availableReplicasByService?: Record<string, number> | null;
    tokenMode?: ProviderTokenMode;
    statusError?: unknown;
    dependencies?: Partial<typeof DEPENDENCIES>;
  }) {
    const changeDeploymentName = vi.fn();
    const useLocalNotes: typeof DEPENDENCIES.useLocalNotes = () => mock<ReturnType<typeof DEPENDENCIES.useLocalNotes>>({ changeDeploymentName });
    let definition = mock<ReturnType<typeof DEPENDENCIES.useDeploymentDefinition>>({
      sdl: input.definitionSdl ?? undefined,
      name: input.name ?? undefined,
      source: input.definitionSource ?? (input.definitionSdl ? "api" : "absent")
    });
    const useDeploymentDefinition: typeof DEPENDENCIES.useDeploymentDefinition = () => definition;
    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ isTrialing: input.isTrialing ?? false });
    const useDeclaredTeeTypes: typeof DEPENDENCIES.useDeclaredTeeTypes = () => [];
    const useDeclaredGpuInterconnect: typeof DEPENDENCIES.useDeclaredGpuInterconnect = () => ({ enabled: false, fabrics: [] });
    const TrialDeploymentBadge = vi.fn(() => <div>trial-badge</div>);
    const ConfidentialComputeBadge = vi.fn(() => <div>tee-badge</div>);
    const GpuInterconnectBadge = vi.fn(() => <div>interconnect-badge</div>);
    const useDeploymentEscrowBalance: typeof DEPENDENCIES.useDeploymentEscrowBalance = () => ({
      balanceUdenom: 0,
      denom: "uact"
    });
    const useDeploymentSettingQuery: typeof DEPENDENCIES.useDeploymentSettingQuery = () =>
      mock<ReturnType<typeof DEPENDENCIES.useDeploymentSettingQuery>>({
        data:
          input.hasSettings === false
            ? undefined
            : mock<NonNullable<ReturnType<typeof DEPENDENCIES.useDeploymentSettingQuery>["data"]>>({
                runtimeLimitHours: input.runtimeLimitHours ?? null,
                runtimeEndsAt: input.runtimeEndsAt ?? null,
                consoleCloseReason: input.consoleCloseReason ?? null
              })
      });
    const CostRate = vi.fn(() => <div>cost-rate</div>);
    const CostBreakdownTooltip = vi.fn(({ children }: { children?: ReactNode }) => <span>cost-tooltip{children}</span>);
    const DeploymentVisitControl = vi.fn(() => <div>visit</div>);
    const availableReplicasByService = input.availableReplicasByService === undefined ? { web: 1 } : input.availableReplicasByService;
    const useLeaseStatuses = vi.fn<typeof DEPENDENCIES.useLeaseStatuses>(items =>
      items.map(() =>
        mock<ReturnType<typeof DEPENDENCIES.useLeaseStatuses>[number]>({
          data: availableReplicasByService
            ? mock<LeaseStatusDto>({
                services: Object.fromEntries(
                  Object.entries(availableReplicasByService).map(([name, available]) => [name, mock<LeaseServiceStatus>({ available })])
                )
              })
            : undefined,
          error: input.statusError ?? null
        })
      )
    );

    const deployment = mock<DeploymentDto>({
      dseq: "1786440078202",
      state: input.state ?? "active",
      cpuAmount: 2,
      gpuAmount: input.gpuAmount ?? 0,
      memoryAmount: 536870912,
      storageAmount: 536870912,
      groups: input.groups ?? [],
      escrowAccount: mock<DeploymentDto["escrowAccount"]>({ state: mock<DeploymentDto["escrowAccount"]["state"]>({ funds: [] }) })
    });

    const leases = input.leases !== undefined ? input.leases : [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })];
    const providers = input.providers ?? [mock<ApiProviderList>({ owner: "akash1provider" })];
    const dependencies = MockComponents(DEPENDENCIES, {
      useLocalNotes,
      useDeploymentDefinition,
      useWallet,
      useDeploymentEscrowBalance,
      useDeploymentSettingQuery,
      useDeclaredTeeTypes,
      useDeclaredGpuInterconnect,
      TrialDeploymentBadge,
      ConfidentialComputeBadge,
      GpuInterconnectBadge,
      CostRate,
      CostBreakdownTooltip,
      DeploymentVisitControl,
      useLeaseStatuses,
      useProviderCredentials: () => mock<UseProviderCredentialsResult>({ tokenMode: input.tokenMode ?? "shared" }),
      useDeploymentStatus: params => useDeploymentStatus({ ...params, dependencies: activityFeedOf(input.activities ?? []) }),
      useCanManageDeployment: () => ({ canManage: true, isLoading: false, isError: false, retry: vi.fn() }),
      ...input.dependencies
    });
    const renderHeader = () => (
      <DeploymentDetailHeader
        deployment={deployment}
        leases={leases}
        providers={providers}
        isLoadingLeaseGpus={input.isLoadingLeaseGpus}
        dependencies={dependencies}
      />
    );

    const { rerender } = render(renderHeader(), { wrapper: TooltipProvider });

    return {
      changeDeploymentName,
      useLeaseStatuses,
      CostRate,
      CostBreakdownTooltip,
      resolveDefinitionWith(sdl: string) {
        definition = mock<ReturnType<typeof DEPENDENCIES.useDeploymentDefinition>>({ sdl, name: input.name ?? undefined, source: "api" });
        rerender(renderHeader());
      }
    };
  }
});
