import type { CosmosHttpService } from "@akashnetwork/http-sdk";
import type { Sequelize } from "sequelize";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { ChainIndexerProviderLeaseRevenuesService } from "@src/chain-indexer/services/provider-lease-revenues/chain-indexer-provider-lease-revenues.service";
import type { TxManagerService } from "../tx-manager/tx-manager.service";
import { FinancialStatsService } from "./financial-stats.service";

const LEGACY_ROWS = [
  { hostUri: "https://provider.europlots.com:8443", usdEarned: "1234.56" },
  { hostUri: "https://provider.akash.pub:8443", usdEarned: "0.07" }
];
const LEGACY_REVENUES = [
  { provider: "https://provider.europlots.com:8443", usdEarned: 1234.56 },
  { provider: "https://provider.akash.pub:8443", usdEarned: 0.07 }
];
const DELEGATED_REVENUES = [{ provider: "https://provider.hurricane.akash.pub:8443", usdEarned: 99.5 }];

describe(FinancialStatsService.name, () => {
  describe("getProviderRevenues", () => {
    it("reads the revenues from the legacy database when they are not delegated", async () => {
      const { service, chainDb, chainIndexerDelegation, chainIndexerProviderLeaseRevenues } = setup({ delegated: false });
      chainDb.query.mockResolvedValueOnce(LEGACY_ROWS as never);

      expect(await service.getProviderRevenues()).toEqual(LEGACY_REVENUES);
      expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("providerLeaseRevenues");
      expect(chainIndexerProviderLeaseRevenues.findRevenues).not.toHaveBeenCalled();
    });

    it("reads what providers earned from managed wallet leases since the trial launch from chain-indexer when delegated", async () => {
      const { service, chainDb, chainIndexerProviderLeaseRevenues } = setup({ delegated: true });
      chainIndexerProviderLeaseRevenues.findRevenues.mockResolvedValue(DELEGATED_REVENUES);

      expect(await service.getProviderRevenues()).toBe(DELEGATED_REVENUES);
      expect(chainIndexerProviderLeaseRevenues.findRevenues).toHaveBeenCalledWith({ memo: "managed wallet tx", afterHeight: 18515430 });
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, chainDb, chainIndexerProviderLeaseRevenues } = setup({ delegated: true });
      chainIndexerProviderLeaseRevenues.findRevenues.mockRejectedValue(new Error("chain-indexer is down"));
      chainDb.query.mockResolvedValueOnce(LEGACY_ROWS as never);

      expect(await service.getProviderRevenues()).toEqual(LEGACY_REVENUES);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, chainDb, chainIndexerProviderLeaseRevenues } = setup({ delegated: true, chainIndexerOnly: true });
      chainIndexerProviderLeaseRevenues.findRevenues.mockRejectedValue(new Error("chain-indexer is down"));

      await expect(service.getProviderRevenues()).rejects.toThrow("chain-indexer is down");
      expect(chainDb.query).not.toHaveBeenCalled();
    });
  });

  function setup(input: { delegated: boolean; chainIndexerOnly?: boolean }) {
    const chainDb = mock<Sequelize>();
    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockImplementation(endpoint => input.delegated && endpoint === "providerLeaseRevenues");
    chainIndexerDelegation.isChainIndexerOnly.mockImplementation(endpoint => !!input.chainIndexerOnly && endpoint === "providerLeaseRevenues");
    const chainIndexerProviderLeaseRevenues = mock<ChainIndexerProviderLeaseRevenuesService>();
    const service = new FinancialStatsService(
      chainDb,
      mock<UserWalletRepository>(),
      mock<CosmosHttpService>(),
      mock<TxManagerService>(),
      chainIndexerDelegation,
      chainIndexerProviderLeaseRevenues
    );

    return { service, chainDb, chainIndexerDelegation, chainIndexerProviderLeaseRevenues };
  }
});
