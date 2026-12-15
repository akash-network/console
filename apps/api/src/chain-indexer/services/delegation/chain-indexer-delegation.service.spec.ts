import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";

describe(ChainIndexerDelegationService.name, () => {
  it("delegates an endpoint when its flag is on and chain-indexer is configured", () => {
    const { service } = setup({ baseUrl: "https://chain-indexer.test", flagsOn: true });

    expect(service.isEnabled("addressTransactions")).toBe(true);
  });

  it("keeps serving from the legacy indexer when the flag is off", () => {
    const { service } = setup({ baseUrl: "https://chain-indexer.test", flagsOn: false });

    expect(service.isEnabled("addressTransactions")).toBe(false);
  });

  it("never delegates without a chain-indexer url, whatever the flag says", () => {
    const { service, featureFlags } = setup({ baseUrl: undefined, flagsOn: true });

    expect(service.isEnabled("dashboardStats")).toBe(false);
    expect(featureFlags.isEnabled).not.toHaveBeenCalled();
  });

  it.each([
    ["addressTransactions", FeatureFlags.CHAIN_INDEXER_ADDRESS_TRANSACTIONS],
    ["dashboardStats", FeatureFlags.CHAIN_INDEXER_DASHBOARD_STATS],
    ["blocks", FeatureFlags.CHAIN_INDEXER_BLOCKS],
    ["transactions", FeatureFlags.CHAIN_INDEXER_TRANSACTIONS],
    ["deploymentMessages", FeatureFlags.CHAIN_INDEXER_DEPLOYMENT_MESSAGES],
    ["deploymentDeposits", FeatureFlags.CHAIN_INDEXER_DEPLOYMENT_DEPOSITS],
    ["grantChanges", FeatureFlags.CHAIN_INDEXER_GRANT_CHANGES],
    ["grantMessages", FeatureFlags.CHAIN_INDEXER_GRANT_MESSAGES],
    ["gpuDeploymentBids", FeatureFlags.CHAIN_INDEXER_GPU_DEPLOYMENT_BIDS],
    ["providerLeaseRevenues", FeatureFlags.CHAIN_INDEXER_PROVIDER_LEASE_REVENUES],
    ["ownerWalletFreezes", FeatureFlags.CHAIN_INDEXER_OWNER_WALLET_FREEZES]
  ] as const)("asks the flag service for the %s endpoint's own flag", (endpoint, flag) => {
    const { service, featureFlags } = setup({ baseUrl: "https://chain-indexer.test", flagsOn: true });

    service.isEnabled(endpoint);

    expect(featureFlags.isEnabled).toHaveBeenCalledWith(flag);
  });

  function setup(input: { baseUrl: string | undefined; flagsOn: boolean }) {
    const config: ChainIndexerConfig = { CHAIN_INDEXER_API_BASE_URL: input.baseUrl, CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000 };
    const featureFlags = mock<FeatureFlagsService>({ isEnabled: vi.fn(() => input.flagsOn) });
    const service = new ChainIndexerDelegationService(config, featureFlags);
    return { service, featureFlags };
  }
});
