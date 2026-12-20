import type { LoggerService } from "@akashnetwork/logging";
import { QueryTypes, type Sequelize } from "sequelize";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import type { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import { emptyProviderGraphData } from "./provider-graph-data.mapper";
import { ProviderGraphDataService } from "./provider-graph-data.service";

describe(ProviderGraphDataService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("getProviderGraphData", () => {
    const legacyDays = [
      { date: new Date("2026-12-19T00:00:00.000Z"), count: 2, cpu: "2136", gpu: "2142", memory: "2148", storage: "4314" },
      { date: new Date("2026-12-20T00:00:00.000Z"), count: 2, cpu: "2736", gpu: "2742", memory: "2748", storage: "5514" }
    ];

    it("reads the daily provider snapshots from the chain database while the provider inventory flag is off", async () => {
      const { service, chainDb, providerInventoryGraphDataService } = setup({ graceMinutes: 90 });
      chainDb.query.mockResolvedValue(legacyDays as never);

      const graph = await service.getProviderGraphData("cpu");

      expect(graph).toEqual({
        currentValue: 2736,
        compareValue: 2136,
        snapshots: [
          { date: "2026-12-19T00:00:00.000Z", value: 2136 },
          { date: "2026-12-20T00:00:00.000Z", value: 2736 }
        ],
        now: { count: 2, cpu: 2736, gpu: 2742, memory: 2748, storage: 5514 },
        compare: { count: 2, cpu: 2136, gpu: 2142, memory: 2148, storage: 4314 }
      });
      expect(chainDb.query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`FROM "providerSnapshot" ps`), {
        type: QueryTypes.SELECT,
        replacements: { grace_duration: 90 }
      });
      expect(providerInventoryGraphDataService.getProviderGraphData).not.toHaveBeenCalled();
    });

    it("returns the empty graph while the chain database knows fewer than two days", async () => {
      const { service, chainDb } = setup();
      chainDb.query.mockResolvedValue([legacyDays[1]] as never);

      expect(await service.getProviderGraphData("count")).toEqual(emptyProviderGraphData);
    });

    it("serves a repeated legacy read from cache", async () => {
      const { service, chainDb } = setup();
      chainDb.query.mockResolvedValue(legacyDays as never);

      await service.getProviderGraphData("gpu");
      await service.getProviderGraphData("gpu");

      expect(chainDb.query).toHaveBeenCalledTimes(1);
    });

    it("reads the graph from provider inventory while the flag is on", async () => {
      const { service, chainDb, providerInventoryGraphDataService, featureFlagsService } = setup({ isProviderInventoryGraphDataEnabled: true });
      const graph = { ...emptyProviderGraphData, currentValue: 83, compareValue: 80 };
      providerInventoryGraphDataService.getProviderGraphData.mockResolvedValue(graph);

      expect(await service.getProviderGraphData("count")).toEqual(graph);
      expect(providerInventoryGraphDataService.getProviderGraphData).toHaveBeenCalledWith("count");
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA);
      expect(chainDb.query).not.toHaveBeenCalled();
    });

    it("falls back to the chain database and logs the route when provider inventory fails", async () => {
      const { service, chainDb, providerInventoryGraphDataService, logger } = setup({ isProviderInventoryGraphDataEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryGraphDataService.getProviderGraphData.mockRejectedValue(error);
      chainDb.query.mockResolvedValue(legacyDays as never);

      expect((await service.getProviderGraphData("memory")).currentValue).toBe(2748);
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/provider-graph-data/memory", error });
    });
  });

  function setup(input: { isProviderInventoryGraphDataEnabled?: boolean; graceMinutes?: number } = {}) {
    cacheEngine.clearAllKeyInCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00.000Z"));

    const chainDb = mock<Sequelize>();
    const config = mock<ProviderConfig>({ PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: input.graceMinutes ?? 180 });
    const providerInventoryGraphDataService = mock<ProviderInventoryGraphDataService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockReturnValue(input.isProviderInventoryGraphDataEnabled ?? false);
    const logger = mock<LoggerService>();
    const service = new ProviderGraphDataService(
      chainDb,
      config,
      providerInventoryGraphDataService,
      new ProviderInventoryDelegationService(featureFlagsService, () => logger)
    );

    return { service, chainDb, providerInventoryGraphDataService, featureFlagsService, logger };
  }
});
