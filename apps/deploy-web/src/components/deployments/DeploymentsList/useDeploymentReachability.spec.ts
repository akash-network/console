import { mock } from "@akashnetwork/dev-config/test/mock";
import type { AxiosResponse } from "axios";
import { AxiosError } from "axios";
import { describe, expect, it, vi } from "bun:test";

import type { ProviderTokenMode, UseProviderCredentialsResult } from "@src/hooks/useProviderCredentials/useProviderCredentials";
import type { LeaseServiceStatus, LeaseStatusDto } from "@src/queries/useLeaseQuery";
import type { DeploymentDto, LeaseDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import type { DEPENDENCIES } from "./useDeploymentReachability";
import { useDeploymentReachability } from "./useDeploymentReachability";

import { act, renderHook } from "@testing-library/react";

describe(useDeploymentReachability.name, () => {
  it("collects the endpoints exposed by every live lease", () => {
    const { result } = setup({
      leases: [lease({ state: "active" })],
      statuses: [{ services: { web: mock<LeaseServiceStatus>({ uris: ["acmecorp.com:443"], available: 1 }) } }]
    });

    expect(result.current.endpoints).toEqual([{ serviceName: "web", host: "acmecorp.com", port: 443, href: "http://acmecorp.com:443" }]);
    expect(result.current.unreachableReason).toBeNull();
  });

  it("hands the deployment's leases back for the status badge to speak for", () => {
    const leases = [lease({ state: "active" })];
    const { result } = setup({ leases, statuses: [null] });

    expect(result.current.leases).toBe(leases);
  });

  it("waits for an address before asking the chain for leases", () => {
    const { useDeploymentLeaseList } = setup({ leases: [], address: "" });

    expect(useDeploymentLeaseList).toHaveBeenCalledWith("", expect.anything(), { enabled: false });
  });

  it("asks for leases once an address is known", () => {
    const { useDeploymentLeaseList } = setup({ leases: [] });

    expect(useDeploymentLeaseList).toHaveBeenCalledWith("akash1owner", expect.anything(), { enabled: true });
  });

  it("reports loading while the leases themselves are still arriving", () => {
    const { result } = setup({ leases: [], isLoadingLeases: true });

    expect(result.current.isLoadingLeases).toBe(true);
    expect(result.current.isLoadingEndpoints).toBe(true);
    expect(result.current.unreachableReason).toBeNull();
  });

  describe("when the list already carries the leases", () => {
    it("reads the leases off the deployment rather than asking the chain for them again", () => {
      const inlineLeases = [lease({ state: "active" })];
      const { result, useDeploymentLeaseList } = setup({ leases: [], inlineLeases });

      expect(result.current.leases).toBe(inlineLeases);
      expect(useDeploymentLeaseList).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ enabled: false }));
    });

    it("reports nothing still loading, since there is nothing left to wait for", () => {
      const { result } = setup({ leases: [], inlineLeases: [], isLoadingLeases: true });

      expect(result.current.isLoadingLeases).toBe(false);
    });

    it("still asks the chain for a deployment that arrived without them", () => {
      const { result, useDeploymentLeaseList } = setup({ leases: [lease({ state: "active" })] });

      expect(result.current.leases).toHaveLength(1);
      expect(useDeploymentLeaseList).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ enabled: true }));
    });
  });

  describe("choosing the provider to ask", () => {
    it("pairs each live lease with the provider that owns it", () => {
      const { useLeaseStatuses, provider } = setup({ leases: [lease({ state: "active", provider: "akash1provider" })], statuses: [null] });

      expect(useLeaseStatuses).toHaveBeenCalledWith([expect.objectContaining({ provider })], expect.anything());
    });

    it("leaves the provider undefined when the lease's provider is not in the list", () => {
      const { useLeaseStatuses } = setup({ leases: [lease({ state: "active", provider: "akash1stranger" })], statuses: [null] });

      expect(useLeaseStatuses).toHaveBeenCalledWith([expect.objectContaining({ provider: undefined })], expect.anything());
    });

    it("leaves the provider undefined when the provider list has not loaded", () => {
      const { useLeaseStatuses } = setup({ leases: [lease({ state: "active" })], statuses: [null], providers: undefined });

      expect(useLeaseStatuses).toHaveBeenCalledWith([expect.objectContaining({ provider: undefined })], expect.anything());
    });

    it("asks nothing for a lease that is no longer live", () => {
      const { useLeaseStatuses } = setup({ leases: [lease({ state: "closed" })] });

      expect(useLeaseStatuses).toHaveBeenCalledWith([], expect.anything());
    });

    it("polls lease status so a card does not go stale while it is on screen", () => {
      const { useLeaseStatuses } = setup({ leases: [lease({ state: "active" })], statuses: [null] });

      expect(useLeaseStatuses).toHaveBeenCalledWith(expect.anything(), { refetchInterval: 30_000 });
    });

    it("re-pairs the leases when the provider list arrives late", () => {
      const { useLeaseStatuses, rerenderWith, provider } = setup({ leases: [lease({ state: "active" })], statuses: [null], providers: undefined });

      expect(useLeaseStatuses).toHaveBeenLastCalledWith([expect.objectContaining({ provider: undefined })], expect.anything());

      rerenderWith({ providers: "load" });

      expect(useLeaseStatuses).toHaveBeenLastCalledWith([expect.objectContaining({ provider })], expect.anything());
    });
  });

  describe("why there is nothing to reach", () => {
    it("reports a deployment without a live lease as not running rather than private", () => {
      const { result } = setup({ leases: [lease({ state: "closed" })] });

      expect(result.current.unreachableReason).toBe("not-running");
    });

    it("reports a deployment with no leases at all as not running", () => {
      const { result } = setup({ leases: [] });

      expect(result.current.unreachableReason).toBe("not-running");
    });

    it("reports a live lease whose status carries no endpoint as private", () => {
      const { result } = setup({
        leases: [lease({ state: "active" })],
        statuses: [{ services: { worker: mock<LeaseServiceStatus>({ uris: [], available: 1 }) } }]
      });

      expect(result.current.unreachableReason).toBe("no-public-endpoint");
    });

    it("reports a live lease whose service has no available replica yet as starting rather than private", () => {
      const { result } = setup({
        leases: [lease({ state: "active" })],
        statuses: [
          {
            services: {
              worker: mock<LeaseServiceStatus>({ uris: [], available: 1 }),
              web: mock<LeaseServiceStatus>({ uris: ["app.example.com"], available: 0 })
            }
          }
        ]
      });

      expect(result.current.endpoints).toEqual([]);
      expect(result.current.unreachableReason).toBe("starting");
    });

    it("reports a starting service even when another provider did not answer", () => {
      const { result } = setup({
        leases: [lease({ state: "active" }), lease({ state: "active", gseq: 2 })],
        statuses: [null, { services: { web: mock<LeaseServiceStatus>({ uris: ["app.example.com"], available: 0 }) } }]
      });

      expect(result.current.unreachableReason).toBe("starting");
    });

    it("reports an unreachable provider only when no live lease returned a status at all", () => {
      const { result } = setup({ leases: [lease({ state: "active" }), lease({ state: "active", gseq: 2 })], statuses: [null, null] });

      expect(result.current.unreachableReason).toBe("provider-unreachable");
    });

    it("prefers the private reading when at least one provider did answer", () => {
      const { result } = setup({
        leases: [lease({ state: "active" }), lease({ state: "active", gseq: 2 })],
        statuses: [null, { services: { worker: mock<LeaseServiceStatus>({ uris: [], available: 1 }) } }]
      });

      expect(result.current.unreachableReason).toBe("no-public-endpoint");
    });

    it("says right away that status is not available with view-only access instead of waiting on polls that never run", () => {
      const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], isStatusPending: true, tokenMode: "view-only" });

      expect(result.current.isLoadingEndpoints).toBe(false);
      expect(result.current.unreachableReason).toBe("status-unavailable");
    });

    it("reports a refused status token as status not available rather than the provider being unreachable", () => {
      const refusal = new AxiosError("Forbidden", "403", undefined, undefined, mock<AxiosResponse>({ status: 403 }));
      const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], statusError: refusal, tokenMode: "per-deployment" });

      expect(result.current.unreachableReason).toBe("status-unavailable");
    });

    it("still reports a view-only deployment without a live lease as not running", () => {
      const { result } = setup({ leases: [lease({ state: "closed" })], tokenMode: "view-only" });

      expect(result.current.unreachableReason).toBe("not-running");
    });

    it("gives no reason at all while a lease status is still pending", () => {
      const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], isStatusPending: true });

      expect(result.current.isLoadingEndpoints).toBe(true);
      expect(result.current.unreachableReason).toBeNull();
    });

    it("gives no reason while endpoints exist", () => {
      const { result } = setup({
        leases: [lease({ state: "active" })],
        statuses: [{ services: { web: mock<LeaseServiceStatus>({ uris: ["up.example.com"], available: 1 }) } }]
      });

      expect(result.current.unreachableReason).toBeNull();
    });

    it("counts a lease in its reclamation grace period as live, since it is still serving", () => {
      const { result } = setup({
        leases: [lease({ state: "reclaiming" })],
        statuses: [{ services: { web: mock<LeaseServiceStatus>({ uris: ["still-up.example.com"], available: 1 }) } }]
      });

      expect(result.current.endpoints).toHaveLength(1);
      expect(result.current.unreachableReason).toBeNull();
    });
  });

  describe("what the workload is doing, read the way the deployment page reads it", () => {
    it("reports starting while a service of a live lease has no ready replica", () => {
      const { result } = setup({
        leases: [lease({ state: "active" })],
        statuses: [{ services: { web: mock<LeaseServiceStatus>({ uris: [], available: 1 }), worker: mock<LeaseServiceStatus>({ uris: [], available: 0 }) } }]
      });

      expect(result.current.workload).toBe("starting");
    });

    it("reports running once every service of every live lease has a ready replica", () => {
      const { result } = setup({
        leases: [lease({ state: "active" }), lease({ state: "active", gseq: 2 })],
        statuses: [
          { services: { web: mock<LeaseServiceStatus>({ uris: [], available: 1 }) } },
          { services: { worker: mock<LeaseServiceStatus>({ uris: [], available: 2 }) } }
        ]
      });

      expect(result.current.workload).toBe("running");
    });

    it("reports a provider that stops answering as unreachable", () => {
      const outage = new AxiosError("Service Unavailable", "503", undefined, undefined, mock<AxiosResponse>({ status: 503 }));
      const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], statusError: outage });

      expect(result.current.workload).toBe("unreachable");
    });

    it("reports nothing with view-only access, so the badge falls back to the chain state", () => {
      const { result } = setup({
        leases: [lease({ state: "active" })],
        statuses: [{ services: { web: mock<LeaseServiceStatus>({ uris: [], available: 0 }) } }],
        tokenMode: "view-only"
      });

      expect(result.current.workload).toBeUndefined();
    });

    it("reports nothing when the status token was refused", () => {
      const refusal = new AxiosError("Forbidden", "403", undefined, undefined, mock<AxiosResponse>({ status: 403 }));
      const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], statusError: refusal, tokenMode: "per-deployment" });

      expect(result.current.workload).toBeUndefined();
    });

    it("reports nothing for a deployment without a live lease", () => {
      const { result } = setup({ leases: [lease({ state: "closed" })] });

      expect(result.current.workload).toBeUndefined();
    });
  });

  describe("when a lease status never settles", () => {
    it("stops waiting and commits to a reason rather than spinning forever", () => {
      vi.useFakeTimers();
      try {
        const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], isStatusPending: true });

        expect(result.current.isLoadingEndpoints).toBe(true);

        act(() => vi.advanceTimersByTime(15_000));

        expect(result.current.isLoadingEndpoints).toBe(false);
        expect(result.current.unreachableReason).toBe("provider-unreachable");
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps waiting right up to the deadline", () => {
      vi.useFakeTimers();
      try {
        const { result } = setup({ leases: [lease({ state: "active" })], statuses: [null], isStatusPending: true });

        act(() => vi.advanceTimersByTime(14_999));

        expect(result.current.isLoadingEndpoints).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("starts waiting when the leases land, not when the card mounts", () => {
      vi.useFakeTimers();
      try {
        const { result, rerenderWith } = setup({ leases: [], isLoadingLeases: true, isStatusPending: true });

        act(() => vi.advanceTimersByTime(15_000));
        rerenderWith({ leases: [lease({ state: "active" })], statuses: [null], isLoadingLeases: false });

        expect(result.current.isLoadingEndpoints).toBe(true);
        expect(result.current.unreachableReason).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives up on a provider that stays silent for the whole wait after its lease landed", () => {
      vi.useFakeTimers();
      try {
        const { result, rerenderWith } = setup({ leases: [], isLoadingLeases: true, isStatusPending: true });

        act(() => vi.advanceTimersByTime(15_000));
        rerenderWith({ leases: [lease({ state: "active" })], statuses: [null], isLoadingLeases: false });
        act(() => vi.advanceTimersByTime(15_000));

        expect(result.current.isLoadingEndpoints).toBe(false);
        expect(result.current.unreachableReason).toBe("provider-unreachable");
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops its timer when the card leaves the screen", () => {
      vi.useFakeTimers();
      try {
        const { unmount } = setup({ leases: [lease({ state: "active" })], statuses: [null], isStatusPending: true });

        unmount();

        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  function lease(input: Partial<LeaseDto>): LeaseDto {
    return mock<LeaseDto>({ dseq: "100", gseq: 1, oseq: 1, provider: "akash1provider", ...input });
  }

  type Input = {
    leases: LeaseDto[];
    inlineLeases?: LeaseDto[];
    statuses?: (Partial<LeaseStatusDto> | null)[];
    isStatusPending?: boolean;
    isLoadingLeases?: boolean;
    address?: string;
    providers?: ApiProviderList[] | undefined | "load";
    tokenMode?: ProviderTokenMode;
    statusError?: unknown;
  };

  function setup(input: Input) {
    let current = input;
    const provider = mock<ApiProviderList>({ owner: "akash1provider", hostUri: "https://provider.example.com" });
    const providerList = [provider];

    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ address: current.address ?? "akash1owner" });

    const useDeploymentLeaseList = vi.fn<typeof DEPENDENCIES.useDeploymentLeaseList>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentLeaseList>>(), {
        data: current.leases,
        isLoading: current.isLoadingLeases ?? false
      })
    );

    const useLeaseStatuses = vi.fn<typeof DEPENDENCIES.useLeaseStatuses>(() =>
      (current.statuses ?? []).map(status =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useLeaseStatuses>[number]>(), {
          data: status as LeaseStatusDto | null,
          isPending: current.isStatusPending ?? false,
          error: current.statusError ?? null
        })
      )
    );

    const deployment = { ...mock<DeploymentDto>({ dseq: "100", state: "active" }), leases: current.inlineLeases };
    const resolveProviders = () => ("providers" in current ? (current.providers === "load" ? providerList : current.providers) : providerList);

    const hook = renderHook(() =>
      useDeploymentReachability({
        deployment,
        providers: resolveProviders() as ApiProviderList[] | undefined,
        dependencies: {
          useWallet,
          useDeploymentLeaseList,
          useLeaseStatuses,
          useProviderCredentials: () => mock<UseProviderCredentialsResult>({ tokenMode: current.tokenMode ?? "shared" })
        }
      })
    );

    return {
      ...hook,
      rerenderWith(next: Partial<Input>) {
        current = { ...current, ...next };
        hook.rerender();
      },
      provider,
      useLeaseStatuses,
      useDeploymentLeaseList
    };
  }
});
