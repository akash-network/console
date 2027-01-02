import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BoundedChainQueryService } from "@src/chain/services/bounded-chain-query/bounded-chain-query.service";
import { ProviderStatsService } from "./provider-stats.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ProviderStatsService.name, () => {
  describe("getProviderActiveLeasesGraphData", () => {
    it("compares the latest day with the one before it", async () => {
      const { service } = setup();

      const graph = await service.getProviderActiveLeasesGraphData(createAkashAddress());

      expect(graph).toEqual({
        currentValue: 7,
        compareValue: 4,
        snapshots: [
          { date: "2026-12-30", value: 4 },
          { date: "2026-12-31", value: 7 }
        ],
        now: { count: 7 },
        compare: { count: 4 }
      });
    });

    it("reads the chain once for repeated requests about one provider", async () => {
      const { service, boundedChainQuery } = setup();
      const provider = createAkashAddress();

      await Promise.all([service.getProviderActiveLeasesGraphData(provider), service.getProviderActiveLeasesGraphData(provider)]);
      await service.getProviderActiveLeasesGraphData(provider);

      expect(boundedChainQuery.select).toHaveBeenCalledTimes(1);
    });

    it("reads the chain for each provider", async () => {
      const { service, boundedChainQuery } = setup();
      const [first, second] = [createAkashAddress(), createAkashAddress()];

      await service.getProviderActiveLeasesGraphData(first);
      await service.getProviderActiveLeasesGraphData(second);

      expect(boundedChainQuery.select.mock.calls.map(([, replacements]) => replacements)).toEqual([{ providerAddress: first }, { providerAddress: second }]);
    });
  });

  function setup() {
    const boundedChainQuery = mock<BoundedChainQueryService>();
    boundedChainQuery.select.mockResolvedValue([
      { date: "2026-12-30", count: 4 },
      { date: "2026-12-31", count: 7 }
    ]);
    const service = new ProviderStatsService(boundedChainQuery);

    return { service, boundedChainQuery };
  }
});
