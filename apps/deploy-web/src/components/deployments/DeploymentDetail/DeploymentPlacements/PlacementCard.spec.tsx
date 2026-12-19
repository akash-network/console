import { TooltipProvider } from "@akashnetwork/ui/components";
import { AxiosError } from "axios";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ForwardedPort, LeaseServiceStatus, LeaseStatusDto } from "@src/queries/useLeaseQuery";
import type { DeploymentGroup, LeaseDto, RpcVerificationRequirement } from "@src/types/deployment";
import type { ApiProviderDetail, ApiProviderList, ProviderVerificationView } from "@src/types/provider";
import { DEPENDENCIES, PlacementCard } from "./PlacementCard";
import type { ManifestServiceDetail } from "./placementModel";
import type { PlacementVerificationPanelProps } from "./PlacementVerificationPanel";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe(PlacementCard.name, () => {
  it("renders the placement name, provider region and provider name", () => {
    setup({
      lease: buildLease({ groupName: "dcloud" }),
      provider: buildProvider({ region: "us-east" })
    });

    expect(screen.getByRole("heading", { name: "dcloud" })).toBeInTheDocument();
    expect(screen.getByLabelText("Placement 1")).toBeInTheDocument();
    expect(screen.getByText("us-east")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Meridian Cloud/ })).toHaveAttribute("href", expect.stringContaining("/providers/akash1p"));
  });

  it("omits the GPU stat when the lease requests no GPU", () => {
    setup();

    expect(screen.getByText("vCPU")).toBeInTheDocument();
    expect(screen.queryByText("GPU")).not.toBeInTheDocument();
  });

  it("shows the GPU stat when the lease requests a GPU", () => {
    setup({ lease: buildLease({ gpuAmount: 1 }) });

    expect(screen.getByText("GPU")).toBeInTheDocument();
  });

  it("shows the gpu count and model when the lease declares one", () => {
    setup({
      lease: buildLease({
        gpuAmount: 1,
        gpuAttributes: [{ key: "vendor/nvidia/model/h100", value: "true" }]
      })
    });

    expect(screen.getByText("GPU").parentElement).toHaveTextContent("1× H100");
  });

  it("names the model the lease's bid offered when the lease asked for any model", () => {
    setup({
      lease: buildLease({
        gpuAmount: 8,
        gpuAttributes: [{ key: "vendor/nvidia/model/*", value: "true" }],
        offeredGpus: {
          gpus: [{ vendor: "nvidia", model: "a100", displayName: "A100", ram: "80Gi", interface: "sxm", count: 8 }],
          recordedAt: "2026-09-21T09:00:00.000Z"
        }
      })
    });

    expect(screen.getByText("GPU").parentElement).toHaveTextContent("8× A100");
  });

  it("holds the gpu model's place while the reading loads", () => {
    setup({
      lease: buildLease({ gpuAmount: 1, gpuAttributes: [{ key: "vendor/nvidia/model/h100", value: "true" }] }),
      isLoadingLeaseGpus: true
    });

    expect(screen.getByTestId("gpu-model-skeleton")).toBeInTheDocument();
  });

  it("expands every service when Expand all is clicked", async () => {
    setup({
      leaseStatus: buildStatus(["web", "api"], {
        web: [{ host: "provider.io", externalPort: 30000, port: 80, available: 1 }],
        api: [{ host: "provider.io", externalPort: 30001, port: 8080, available: 1 }]
      }),
      dependencies: { PlacementServiceRow: DEPENDENCIES.PlacementServiceRow }
    });

    expect(screen.queryByText("Ports")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /expand all/i }));

    expect(screen.getAllByText("Ports")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /collapse all/i })).toBeInTheDocument();
  });

  it("hides the region when the provider has not declared one", () => {
    setup({ provider: buildProvider() });

    expect(screen.getByRole("link", { name: /Meridian Cloud/ })).toBeInTheDocument();
    expect(screen.queryByText("us-east")).not.toBeInTheDocument();
  });

  it("separates the region from the provider name when both are known", () => {
    const { container } = setup({ provider: buildProvider({ region: "us-east" }) });

    expect(container.querySelector("svg.lucide-chevron-right")).toBeInTheDocument();
  });

  it("drops the separator when the provider has not declared a region", () => {
    const { container } = setup({ provider: buildProvider() });

    expect(container.querySelector("svg.lucide-chevron-right")).not.toBeInTheDocument();
  });

  it("hides expand all when the lease is closed", () => {
    setup({ lease: buildLease({ state: "closed" }), leaseStatus: null });

    expect(screen.queryByRole("button", { name: /expand all/i })).not.toBeInTheDocument();
  });

  it("hides expand all when the lease has been reclaimed while still active", () => {
    setup({ lease: buildLease({ groupState: "paused" }) });

    expect(screen.queryByRole("button", { name: /expand all/i })).not.toBeInTheDocument();
  });

  it("renders one service row per live service reported by the lease status", () => {
    const PlacementServiceRow = vi.fn(() => <div>service-row</div>);
    setup({ leaseStatus: buildStatus(["web", "api"]), dependencies: { PlacementServiceRow } });

    expect(PlacementServiceRow).toHaveBeenCalledTimes(2);
  });

  it("falls back to manifest services when no live status is available", () => {
    const PlacementServiceRow = vi.fn(() => <div>service-row</div>);
    setup({ leaseStatus: null, manifestServices: { web: {}, worker: {} }, dependencies: { PlacementServiceRow } });

    expect(PlacementServiceRow).toHaveBeenCalledTimes(2);
  });

  it("scopes the fallback to the placement's own services when the manifest lists more than one placement", () => {
    const PlacementServiceRow = vi.fn(() => <div>service-row</div>);
    setup({
      leaseStatus: null,
      manifestServices: { web: {}, worker: {}, api: {} },
      placementServices: { web: {}, worker: {} },
      dependencies: { PlacementServiceRow }
    });

    expect(PlacementServiceRow).toHaveBeenCalledTimes(2);
  });

  it("marks service rows pending while the lease status is loading", () => {
    const PlacementServiceRow = vi.fn((_props: Parameters<typeof DEPENDENCIES.PlacementServiceRow>[0]) => <div>service-row</div>);
    setup({ leaseStatus: null, isLeaseStatusPending: true, manifestServices: { web: {} }, dependencies: { PlacementServiceRow } });

    expect(PlacementServiceRow.mock.calls[0][0]).toEqual(expect.objectContaining({ isLeaseStatusPending: true }));
  });

  it("does not mark rows pending once the lease is closed", () => {
    const PlacementServiceRow = vi.fn((_props: Parameters<typeof DEPENDENCIES.PlacementServiceRow>[0]) => <div>service-row</div>);
    setup({
      lease: buildLease({ state: "closed" }),
      leaseStatus: null,
      isLeaseStatusPending: true,
      manifestServices: { web: {} },
      dependencies: { PlacementServiceRow }
    });

    expect(PlacementServiceRow.mock.calls[0][0]).toEqual(expect.objectContaining({ isLeaseStatusPending: false }));
  });

  it("does not mark rows pending while the provider is unknown", () => {
    const PlacementServiceRow = vi.fn((_props: Parameters<typeof DEPENDENCIES.PlacementServiceRow>[0]) => <div>service-row</div>);
    setup({ provider: undefined, leaseStatus: null, isLeaseStatusPending: true, manifestServices: { web: {} }, dependencies: { PlacementServiceRow } });

    expect(PlacementServiceRow.mock.calls[0][0]).toEqual(expect.objectContaining({ isLeaseStatusPending: false }));
  });

  it("does not mark rows pending when the status query stays disabled and never fetches", () => {
    const PlacementServiceRow = vi.fn((_props: Parameters<typeof DEPENDENCIES.PlacementServiceRow>[0]) => <div>service-row</div>);
    setup({ leaseStatus: null, manifestServices: { web: {} }, dependencies: { PlacementServiceRow } });

    expect(PlacementServiceRow.mock.calls[0][0]).toEqual(expect.objectContaining({ isLeaseStatusPending: false }));
  });

  it("shows the reclamation card and no reclaiming badge when the lease has been reclaimed", () => {
    const ReclamationCard = vi.fn(() => <div>reclamation</div>);
    setup({ lease: buildLease({ state: "closed", groupState: "paused" }), leaseStatus: null, dependencies: { ReclamationCard } });

    expect(screen.getByText("reclamation")).toBeInTheDocument();
    expect(screen.queryByText("Reclaiming")).not.toBeInTheDocument();
  });

  it("shows a reclaiming status while the lease is in the reclamation grace period", () => {
    setup({ lease: buildLease({ state: "reclaiming" }) });

    expect(screen.getByText("Reclaiming")).toBeInTheDocument();
  });

  it("does not show a reclaiming status for an active lease", () => {
    setup();

    expect(screen.queryByText("Reclaiming")).not.toBeInTheDocument();
  });

  it("passes the on-chain policy and API provider facts to the verification panel when enabled", () => {
    const PlacementVerificationPanel = vi.fn((_props: PlacementVerificationPanelProps) => <div>verification-panel</div>);
    const verification = mock<ProviderVerificationView>({ provider: "akash1p" });

    setup({
      lease: buildLease({ verification: buildVerificationRequirement(), signedBy: { all_of: ["akash1legacy"], any_of: [] } }),
      providerDetail: buildProviderDetail(verification),
      dependencies: { useFlag: () => true, PlacementVerificationPanel }
    });

    expect(screen.getByText("verification-panel")).toBeInTheDocument();
    expect(PlacementVerificationPanel.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        placementName: "dcloud",
        policy: {
          legacySignedBy: { allOf: ["akash1legacy"], anyOf: [] },
          verification: expect.objectContaining({ minTier: "L2" })
        },
        verification
      })
    );
  });

  it("does not mount the verification panel while the feature flag is disabled", () => {
    const PlacementVerificationPanel = vi.fn((_props: PlacementVerificationPanelProps) => <div>verification-panel</div>);
    const useProviderDetail = vi.fn(() => mock<ReturnType<typeof DEPENDENCIES.useProviderDetail>>({ data: null }));

    setup({
      lease: buildLease({ verification: buildVerificationRequirement() }),
      dependencies: { useFlag: () => false, useProviderDetail, PlacementVerificationPanel }
    });

    expect(PlacementVerificationPanel).not.toHaveBeenCalled();
    expect(useProviderDetail).toHaveBeenCalledWith("akash1p", { enabled: false });
  });

  function buildLease(input?: {
    groupName?: string;
    state?: string;
    groupState?: string;
    gpuAmount?: number;
    gpuAttributes?: { key: string; value: string }[];
    offeredGpus?: LeaseDto["offeredGpus"];
    signedBy?: { all_of: string[]; any_of: string[] };
    verification?: RpcVerificationRequirement;
  }) {
    const lease = mock<LeaseDto>({
      offeredGpus: input?.offeredGpus,
      id: "1",
      provider: "akash1p",
      state: input?.state ?? "active",
      cpuAmount: 6,
      gpuAmount: input?.gpuAmount ?? 0,
      memoryAmount: 1_000_000,
      storageAmount: 2_000_000
    });
    lease.group = {
      state: input?.groupState ?? "active",
      group_spec: {
        name: input?.groupName ?? "dcloud",
        requirements: {
          signed_by: input?.signedBy ?? { all_of: [], any_of: [] },
          verification: input?.verification,
          attributes: []
        },
        resources: input?.gpuAttributes ? [{ resource: { gpu: { attributes: input.gpuAttributes } } }] : []
      }
    } as unknown as DeploymentGroup;
    return lease;
  }

  function buildStatus(serviceNames: string[], forwardedPorts: Record<string, ForwardedPort[]> = {}) {
    return mock<LeaseStatusDto>({
      services: Object.fromEntries(serviceNames.map(name => [name, mock<LeaseServiceStatus>({ name, available: 1, uris: [] })])),
      forwarded_ports: forwardedPorts,
      ips: {}
    });
  }

  function buildProvider(input?: { region?: string }) {
    const provider = mock<ApiProviderList>({
      owner: "akash1p",
      organization: "Meridian Cloud",
      locationRegion: "",
      attributes: input?.region ? [{ key: "region", value: input.region, auditedBy: [] }] : [],
      verification: null
    });
    provider.verification = null;
    return provider;
  }

  function buildProviderDetail(verification: ProviderVerificationView): ApiProviderDetail {
    return mock<ApiProviderDetail>({ owner: "akash1p", verification });
  }

  function buildVerificationRequirement(): RpcVerificationRequirement {
    return {
      min_tier: "verification_tier_verified",
      required_capabilities: ["capability_persistent_storage"],
      required_auditors: ["akash1auditor"],
      auditor_mode: "auditor_selection_mode_any",
      min_auditor_count: 1
    };
  }

  it.each([502, 503])("warns that the provider is not responding when lease status fails with %s", status => {
    setup({ leaseStatusError: new AxiosError("Unavailable", String(status), undefined, undefined, { status } as never) });

    expect(screen.queryByText("Provider not responding")).toBeInTheDocument();
  });

  it("drops the warning once the lease is no longer live", () => {
    setup({
      lease: buildLease({ state: "closed" }),
      leaseStatusError: new AxiosError("Unavailable", "502", undefined, undefined, { status: 502 } as never)
    });

    expect(screen.queryByText("Provider not responding")).not.toBeInTheDocument();
  });

  it("does not warn when lease status simply reports nothing", () => {
    setup({ leaseStatus: null });

    expect(screen.queryByText("Provider not responding")).not.toBeInTheDocument();
  });

  it("explains how to recover a lease whose provider is not responding", () => {
    const ReclamationCard = vi.fn((_props: Parameters<typeof DEPENDENCIES.ReclamationCard>[0]) => <div>recovery</div>);
    const lease = buildLease();
    setup({
      lease,
      leaseStatusError: new AxiosError("Unavailable", "502", undefined, undefined, { status: 502 } as never),
      dependencies: { ReclamationCard }
    });

    expect(screen.getByText("recovery")).toBeInTheDocument();
    expect(ReclamationCard.mock.calls[0][0]).toEqual(expect.objectContaining({ lease, dseq: "123", cause: "unreachable" }));
  });

  it("explains only the reclamation when a reclaimed lease's provider is also not responding", () => {
    const ReclamationCard = vi.fn((_props: Parameters<typeof DEPENDENCIES.ReclamationCard>[0]) => <div>recovery</div>);
    setup({
      lease: buildLease({ groupState: "paused" }),
      leaseStatusError: new AxiosError("Unavailable", "503", undefined, undefined, { status: 503 } as never),
      dependencies: { ReclamationCard }
    });

    expect(ReclamationCard).toHaveBeenCalledTimes(1);
    expect(ReclamationCard.mock.calls[0][0]).not.toHaveProperty("cause");
  });

  it("offers no recovery while the provider answers", () => {
    const ReclamationCard = vi.fn(() => <div>recovery</div>);
    setup({ dependencies: { ReclamationCard } });

    expect(screen.queryByText("recovery")).not.toBeInTheDocument();
  });

  function setup(input?: {
    lease?: LeaseDto;
    provider?: ApiProviderList;
    providerDetail?: ApiProviderDetail | null;
    leaseStatus?: LeaseStatusDto | null;
    leaseStatusError?: unknown;
    isLeaseStatusPending?: boolean;
    manifestServices?: Record<string, ManifestServiceDetail>;
    placementServices?: Record<string, ManifestServiceDetail>;
    isLoadingLeaseGpus?: boolean;
    dependencies?: Partial<typeof DEPENDENCIES>;
  }) {
    const leaseStatus = input && "leaseStatus" in input ? input.leaseStatus : buildStatus(["web"]);
    const useLeaseStatus: typeof DEPENDENCIES.useLeaseStatus = () =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useLeaseStatus>>(), {
        data: leaseStatus,
        error: input?.leaseStatusError ?? null,
        isPending: !leaseStatus && !input?.leaseStatusError,
        isLoading: input?.isLeaseStatusPending ?? false
      });
    const useProviderDetail: typeof DEPENDENCIES.useProviderDetail = () =>
      mock<ReturnType<typeof DEPENDENCIES.useProviderDetail>>({ data: input?.providerDetail ?? null });
    const useTeeResourceCarveouts: typeof DEPENDENCIES.useTeeResourceCarveouts = () => [];

    return render(
      <TooltipProvider>
        <PlacementCard
          index={0}
          lease={input?.lease ?? buildLease()}
          provider={input && "provider" in input ? input.provider : buildProvider()}
          manifestServices={input?.manifestServices ?? {}}
          placementServices={input?.placementServices}
          dseq="123"
          isLoadingLeaseGpus={input?.isLoadingLeaseGpus}
          onClosed={vi.fn()}
          dependencies={MockComponents(DEPENDENCIES, { useLeaseStatus, useProviderDetail, useTeeResourceCarveouts, ...input?.dependencies })}
        />
      </TooltipProvider>
    );
  }
});
