import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { UACT_DENOM } from "@src/config/denom.config";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";
import type { Balances } from "@src/types";
import type { LeaseDto } from "@src/types/deployment";
import type { DEPENDENCIES } from "./useReleasableTrialCredit";
import { useReleasableTrialCredit } from "./useReleasableTrialCredit";

import { renderHook } from "@testing-library/react";

const ADDRESS = "akash1trialwallet";

describe(useReleasableTrialCredit.name, () => {
  it("counts what every open deployment without a provider holds", () => {
    const { result } = setup({ escrowUsdByDseq: { "1": 0.5, "2": 0.25 } });

    expect(result.current).toBe(0.75);
  });

  it("leaves out a deployment running on a provider, which a new deployment does not close", () => {
    const { result } = setup({ escrowUsdByDseq: { "1": 0.48, "2": 0.5 }, leasedDseqs: ["1"] });

    expect(result.current).toBe(0.5);
  });

  it("leaves out a deployment whose lease is still being created", () => {
    const { result } = setup({
      escrowUsdByDseq: { "1": 0.5 },
      activities: [mock<Activity>({ type: "lease_create", status: "pending", meta: { dseq: "1" } })]
    });

    expect(result.current).toBe(0);
  });

  it.each([
    { activity: "a lease that could not be created", type: "lease_create", status: "failed" },
    { activity: "another pending action", type: "deployment_update", status: "pending" }
  ] as const)("counts a deployment with $activity", ({ type, status }) => {
    const { result } = setup({ escrowUsdByDseq: { "1": 0.5 }, activities: [mock<Activity>({ type, status, meta: { dseq: "1" } })] });

    expect(result.current).toBe(0.5);
  });

  it.each([
    { source: "balances", isMissing: { isMissingBalances: true } },
    { source: "leases", isMissing: { isMissingLeases: true } },
    { source: "activities", isMissing: { isMissingActivities: true } }
  ])("does not know what is released until the $source load", ({ isMissing }) => {
    const { result } = setup({ escrowUsdByDseq: { "1": 0.5 }, ...isMissing });

    expect(result.current).toBeUndefined();
  });

  it("reads the wallet's live leases and the activity feed once asked to", () => {
    const { useBalances, useAllLeases, useActivityFeedQuery } = setup({ escrowUsdByDseq: {} });

    expect(useBalances).toHaveBeenCalledWith(ADDRESS, { enabled: true });
    expect(useAllLeases).toHaveBeenCalledWith(ADDRESS, { state: ["active", "reclaiming"], enabled: true });
    expect(useActivityFeedQuery).toHaveBeenCalledWith({ enabled: true });
  });

  it("reads nothing until asked to", () => {
    const { useBalances, useAllLeases, useActivityFeedQuery } = setup({ escrowUsdByDseq: {}, enabled: false });

    expect(useBalances).toHaveBeenCalledWith(ADDRESS, { enabled: false });
    expect(useAllLeases).toHaveBeenCalledWith(ADDRESS, expect.objectContaining({ enabled: false }));
    expect(useActivityFeedQuery).toHaveBeenCalledWith({ enabled: false });
  });

  function setup(input: {
    escrowUsdByDseq: Record<string, number>;
    leasedDseqs?: string[];
    activities?: Activity[];
    enabled?: boolean;
    isMissingBalances?: boolean;
    isMissingLeases?: boolean;
    isMissingActivities?: boolean;
  }) {
    const activeDeployments = Object.entries(input.escrowUsdByDseq).map(([dseq, usd]) => ({
      dseq,
      escrow: { settledAt: 1, funds: [{ denom: UACT_DENOM, amount: String(usd * 1_000_000) }] }
    }));
    const useBalances = vi.fn<typeof DEPENDENCIES.useBalances>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useBalances>>(), {
        data: input.isMissingBalances ? undefined : Object.assign(mock<Balances>(), { activeDeployments })
      })
    );
    const useAllLeases = vi.fn<typeof DEPENDENCIES.useAllLeases>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAllLeases>>(), {
        data: input.isMissingLeases ? undefined : (input.leasedDseqs ?? []).map(dseq => mock<LeaseDto>({ dseq }))
      })
    );
    const useActivityFeedQuery = vi.fn<typeof DEPENDENCIES.useActivityFeedQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useActivityFeedQuery>>(), {
        data: input.isMissingActivities ? undefined : { activities: input.activities ?? [], unseenCount: 0, newestCreatedAt: undefined }
      })
    );
    const dependencies: typeof DEPENDENCIES = {
      useWallet: () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ address: ADDRESS }),
      usePricing: () => mock<ReturnType<typeof DEPENDENCIES.usePricing>>({ udenomToUsd: amount => Number(amount) / 1_000_000 }),
      useBalances,
      useAllLeases,
      useActivityFeedQuery
    };
    const { result } = renderHook(() => useReleasableTrialCredit({ enabled: input.enabled ?? true, dependencies }));

    return { result, useBalances, useAllLeases, useActivityFeedQuery };
  }
});
