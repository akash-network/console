import type { AkashBlock as Block, Lease, Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { Day } from "@akashnetwork/database/dbSchemas/base";
import type { CosmosHttpService } from "@akashnetwork/http-sdk";
import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import type { DenomExchangeService } from "@src/chain/services/denom-exchange/denom-exchange.service";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { SinkMigrationMilestone } from "@src/dashboard/config/sink-migration-milestones.config";
import type { LeasesDurationQuery } from "@src/dashboard/http-schemas/leases-duration/leases-duration.schema";
import type { DashboardConfig } from "@src/dashboard/providers/config.provider";
import type { DayRepository } from "@src/gpu/repositories/day.repository";
import type { ProviderInventoryCapacityHttpService } from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import type { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import type { StatsRepository } from "../../repositories/stats";
import type { SinkDashboardTotalsRow, SinkTransferRow } from "../../repositories/stats/stats.repository";
import type { TrialCreditSpendDayRepository } from "../../repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import type { ConsoleTrialCreditSpendService, SpendWindow } from "../console-trial-credit-spend/console-trial-credit-spend.service";
import type { FrozenWalletStatsService } from "../frozen-wallet-stats/frozen-wallet-stats.service";
import { StatsService } from "./stats.service";
import { isValidGraphDataName } from "./stats.types";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createInventoryNetworkCapacity } from "@test/seeders/provider-inventory-capacity.seeder";

describe(StatsService.name, () => {
  describe("getNetworkCapacity", () => {
    it("returns empty capacity when no providers found", async () => {
      const { service } = setup();

      const result = await service.getNetworkCapacity();

      expect(result).toEqual({
        activeProviderCount: 0,
        resources: {
          cpu: { active: 0, pending: 0, available: 0, total: 0 },
          gpu: { active: 0, pending: 0, available: 0, total: 0 },
          memory: { active: 0, pending: 0, available: 0, total: 0 },
          storage: {
            ephemeral: { active: 0, pending: 0, available: 0, total: 0 },
            persistent: { active: 0, pending: 0, available: 0, total: 0 },
            total: { active: 0, pending: 0, available: 0, total: 0 }
          }
        }
      });
    });

    it("aggregates resources from single provider", async () => {
      const { service, statsRepository } = setup();

      const mockSnapshot = {
        activeCPU: 1000,
        pendingCPU: 200,
        availableCPU: 3000,
        activeGPU: 2,
        pendingGPU: 1,
        availableGPU: 5,
        activeMemory: 1073741824,
        pendingMemory: 536870912,
        availableMemory: 4294967296,
        activeEphemeralStorage: 10737418240,
        pendingEphemeralStorage: 5368709120,
        availableEphemeralStorage: 53687091200,
        activePersistentStorage: 21474836480,
        pendingPersistentStorage: 10737418240,
        availablePersistentStorage: 107374182400
      };

      const mockProvider = {
        hostUri: "https://provider1.example.com",
        lastSuccessfulSnapshot: mockSnapshot
      };

      statsRepository.findActiveProvidersWithSnapshots.mockResolvedValue([mockProvider as unknown as Provider]);

      const result = await service.getNetworkCapacity();

      expect(result).toEqual({
        activeProviderCount: 1,
        resources: {
          cpu: {
            active: 1000,
            pending: 200,
            available: 3000,
            total: 4200
          },
          gpu: {
            active: 2,
            pending: 1,
            available: 5,
            total: 8
          },
          memory: {
            active: 1073741824,
            pending: 536870912,
            available: 4294967296,
            total: 5905580032
          },
          storage: {
            ephemeral: {
              active: 10737418240,
              pending: 5368709120,
              available: 53687091200,
              total: 69793218560
            },
            persistent: {
              active: 21474836480,
              pending: 10737418240,
              available: 107374182400,
              total: 139586437120
            },
            total: {
              active: 32212254720,
              pending: 16106127360,
              available: 161061273600,
              total: 209379655680
            }
          }
        }
      });
    });

    it("aggregates resources from multiple providers", async () => {
      const { service, statsRepository } = setup();

      const mockSnapshot1 = {
        activeCPU: 1000,
        pendingCPU: 100,
        availableCPU: 2000,
        activeGPU: 1,
        pendingGPU: 0,
        availableGPU: 3,
        activeMemory: 1073741824,
        pendingMemory: 0,
        availableMemory: 2147483648,
        activeEphemeralStorage: 10737418240,
        pendingEphemeralStorage: 0,
        availableEphemeralStorage: 21474836480,
        activePersistentStorage: 5368709120,
        pendingPersistentStorage: 0,
        availablePersistentStorage: 10737418240
      };

      const mockSnapshot2 = {
        activeCPU: 500,
        pendingCPU: 50,
        availableCPU: 1000,
        activeGPU: 2,
        pendingGPU: 1,
        availableGPU: 5,
        activeMemory: 536870912,
        pendingMemory: 268435456,
        availableMemory: 1073741824,
        activeEphemeralStorage: 5368709120,
        pendingEphemeralStorage: 2684354560,
        availableEphemeralStorage: 10737418240,
        activePersistentStorage: 2684354560,
        pendingPersistentStorage: 1342177280,
        availablePersistentStorage: 5368709120
      };

      const mockProviders = [
        { hostUri: "https://provider1.example.com", lastSuccessfulSnapshot: mockSnapshot1 },
        { hostUri: "https://provider2.example.com", lastSuccessfulSnapshot: mockSnapshot2 }
      ];

      statsRepository.findActiveProvidersWithSnapshots.mockResolvedValue(mockProviders as unknown as Provider[]);

      const result = await service.getNetworkCapacity();

      expect(result).toEqual({
        activeProviderCount: 2,
        resources: {
          cpu: {
            active: 1500,
            pending: 150,
            available: 3000,
            total: 4650
          },
          gpu: {
            active: 3,
            pending: 1,
            available: 8,
            total: 12
          },
          memory: {
            active: 1610612736,
            pending: 268435456,
            available: 3221225472,
            total: 5100273664
          },
          storage: {
            ephemeral: {
              active: 16106127360,
              pending: 2684354560,
              available: 32212254720,
              total: 51002736640
            },
            persistent: {
              active: 8053063680,
              pending: 1342177280,
              available: 16106127360,
              total: 25501368320
            },
            total: {
              active: 24159191040,
              pending: 4026531840,
              available: 48318382080,
              total: 76504104960
            }
          }
        }
      });
    });

    it("deduplicates providers with the same hostUri", async () => {
      const { service, statsRepository } = setup();

      const mockSnapshot1 = {
        activeCPU: 1000,
        pendingCPU: 0,
        availableCPU: 2000,
        activeGPU: 1,
        pendingGPU: 0,
        availableGPU: 3,
        activeMemory: 1073741824,
        pendingMemory: 0,
        availableMemory: 2147483648,
        activeEphemeralStorage: 10737418240,
        pendingEphemeralStorage: 0,
        availableEphemeralStorage: 21474836480,
        activePersistentStorage: 5368709120,
        pendingPersistentStorage: 0,
        availablePersistentStorage: 10737418240
      };

      const mockSnapshot2 = {
        activeCPU: 500,
        pendingCPU: 50,
        availableCPU: 1000,
        activeGPU: 2,
        pendingGPU: 1,
        availableGPU: 5,
        activeMemory: 536870912,
        pendingMemory: 268435456,
        availableMemory: 1073741824,
        activeEphemeralStorage: 5368709120,
        pendingEphemeralStorage: 2684354560,
        availableEphemeralStorage: 10737418240,
        activePersistentStorage: 2684354560,
        pendingPersistentStorage: 1342177280,
        availablePersistentStorage: 5368709120
      };

      const mockProviders = [
        { hostUri: "https://provider1.example.com", lastSuccessfulSnapshot: mockSnapshot1 },
        { hostUri: "https://provider1.example.com", lastSuccessfulSnapshot: mockSnapshot2 }
      ];

      statsRepository.findActiveProvidersWithSnapshots.mockResolvedValue(mockProviders as unknown as Provider[]);

      const result = await service.getNetworkCapacity();

      expect(result.activeProviderCount).toBe(1);
      expect(result.resources.cpu).toEqual({
        active: 1000,
        pending: 0,
        available: 2000,
        total: 3000
      });
    });

    it("handles null values in snapshot fields", async () => {
      const { service, statsRepository } = setup();

      const mockSnapshot = {
        activeCPU: null,
        pendingCPU: undefined,
        availableCPU: 1000,
        activeGPU: 0,
        pendingGPU: null,
        availableGPU: 2,
        activeMemory: null,
        pendingMemory: null,
        availableMemory: 1073741824,
        activeEphemeralStorage: null,
        pendingEphemeralStorage: null,
        availableEphemeralStorage: 10737418240,
        activePersistentStorage: null,
        pendingPersistentStorage: null,
        availablePersistentStorage: 5368709120
      };

      const mockProvider = {
        hostUri: "https://provider1.example.com",
        lastSuccessfulSnapshot: mockSnapshot
      };

      statsRepository.findActiveProvidersWithSnapshots.mockResolvedValue([mockProvider as unknown as Provider]);

      const result = await service.getNetworkCapacity();

      expect(result).toEqual({
        activeProviderCount: 1,
        resources: {
          cpu: {
            active: 0,
            pending: 0,
            available: 1000,
            total: 1000
          },
          gpu: {
            active: 0,
            pending: 0,
            available: 2,
            total: 2
          },
          memory: {
            active: 0,
            pending: 0,
            available: 1073741824,
            total: 1073741824
          },
          storage: {
            ephemeral: {
              active: 0,
              pending: 0,
              available: 10737418240,
              total: 10737418240
            },
            persistent: {
              active: 0,
              pending: 0,
              available: 5368709120,
              total: 5368709120
            },
            total: {
              active: 0,
              pending: 0,
              available: 16106127360,
              total: 16106127360
            }
          }
        }
      });
    });

    it("calls findActiveProvidersWithSnapshots", async () => {
      const { service, statsRepository } = setup();

      await service.getNetworkCapacity();

      expect(statsRepository.findActiveProvidersWithSnapshots).toHaveBeenCalledOnce();
    });

    it("reads the chain database without asking provider inventory while the flag is off", async () => {
      const { service, providerInventoryCapacityHttpService, featureFlagsService } = setup();

      expect((await service.getNetworkCapacity()).activeProviderCount).toBe(0);
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY);
      expect(providerInventoryCapacityHttpService.findNetworkCapacity).not.toHaveBeenCalled();
    });

    it("serves provider inventory's network capacity without its node count while the flag is on", async () => {
      const { service, statsRepository, providerInventoryCapacityHttpService } = setup({
        isProviderInventoryNetworkCapacityEnabled: true,
        providerUptimeGracePeriodMinutes: 45
      });
      const capacity = createInventoryNetworkCapacity({ activeProviderCount: 80 });
      providerInventoryCapacityHttpService.findNetworkCapacity.mockResolvedValue(capacity);

      expect(await service.getNetworkCapacity()).toEqual({ activeProviderCount: 80, resources: capacity.resources });
      expect(providerInventoryCapacityHttpService.findNetworkCapacity).toHaveBeenCalledExactlyOnceWith({ graceMinutes: 45 });
      expect(statsRepository.findActiveProvidersWithSnapshots).not.toHaveBeenCalled();
    });

    it("falls back to the chain database without caching its answer as provider inventory's", async () => {
      const { service, providerInventoryCapacityHttpService, logger } = setup({ isProviderInventoryNetworkCapacityEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryCapacityHttpService.findNetworkCapacity
        .mockRejectedValueOnce(error)
        .mockResolvedValue(createInventoryNetworkCapacity({ activeProviderCount: 80 }));

      expect((await service.getNetworkCapacity()).activeProviderCount).toBe(0);
      expect((await service.getNetworkCapacity()).activeProviderCount).toBe(80);
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/network-capacity", error });
    });
  });

  describe("getLegacyNetworkCapacity", () => {
    it("flattens provider inventory's network capacity for the dashboard while the flag is on", async () => {
      const { service, providerInventoryCapacityHttpService } = setup({ isProviderInventoryNetworkCapacityEnabled: true });
      const capacity = createInventoryNetworkCapacity({ activeProviderCount: 80 });
      providerInventoryCapacityHttpService.findNetworkCapacity.mockResolvedValue(capacity);

      const result = await service.getLegacyNetworkCapacity();

      expect(result).toMatchObject({
        activeProviderCount: 80,
        activeGPU: capacity.resources.gpu.active,
        totalStorage: capacity.resources.storage.total.total
      });
    });

    it("logs the dashboard route when it falls back to the chain database", async () => {
      const { service, providerInventoryCapacityHttpService, logger } = setup({ isProviderInventoryNetworkCapacityEnabled: true });
      const error = new Error("Provider inventory timed out");
      providerInventoryCapacityHttpService.findNetworkCapacity.mockRejectedValue(error);

      expect((await service.getLegacyNetworkCapacity()).activeProviderCount).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/dashboard-data", error });
    });
  });

  describe("isValidGraphDataName", () => {
    it("returns true for valid graph data names", () => {
      expect(isValidGraphDataName("dailyUAktSpent")).toBe(true);
      expect(isValidGraphDataName("totalAktBurnedForAct")).toBe(true);
      expect(isValidGraphDataName("collateralRatio")).toBe(true);
      expect(isValidGraphDataName("vaultAkt")).toBe(true);
      expect(isValidGraphDataName("outstandingAct")).toBe(true);
    });

    it("returns false for invalid graph data names", () => {
      expect(isValidGraphDataName("invalidName")).toBe(false);
      expect(isValidGraphDataName("")).toBe(false);
      expect(isValidGraphDataName("randomMetric")).toBe(false);
    });
  });

  describe("getGraphData", () => {
    const day1 = new Date("2024-01-01");
    const day2 = new Date("2024-01-02");
    const day3 = new Date("2024-01-03");

    it("returns snapshot-derived values for totalAktBurnedForAct", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: 100 } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 300 } },
        { date: day3, lastBlock: { totalUaktBurnedForUact: 600 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { totalUaktBurnedForUact: 600 }, { totalUaktBurnedForUact: 300 });

      const result = await service.getGraphData("totalAktBurnedForAct");

      expect(result).toEqual({
        currentValue: 600,
        compareValue: 300,
        snapshots: [
          { date: day1, value: 100 },
          { date: day2, value: 300 },
          { date: day3, value: 600 }
        ]
      });
    });

    it("returns relative snapshot-derived values for dailyAktBurnedForAct", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: 100 } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 300 } },
        { date: day3, lastBlock: { totalUaktBurnedForUact: 600 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { totalUaktBurnedForUact: 600 }, { totalUaktBurnedForUact: 300 }, { totalUaktBurnedForUact: 100 });

      const result = await service.getGraphData("dailyAktBurnedForAct");

      expect(result).toEqual({
        currentValue: 300,
        compareValue: 200,
        snapshots: [
          { date: day1, value: 100 },
          { date: day2, value: 200 },
          { date: day3, value: 300 }
        ]
      });
    });

    it("returns snapshot-derived values for totalActMinted", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUactMinted: 500 } },
        { date: day2, lastBlock: { totalUactMinted: 1200 } },
        { date: day3, lastBlock: { totalUactMinted: 2000 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { totalUactMinted: 2000 }, { totalUactMinted: 1200 });

      const result = await service.getGraphData("totalActMinted");

      expect(result).toEqual({
        currentValue: 2000,
        compareValue: 1200,
        snapshots: [
          { date: day1, value: 500 },
          { date: day2, value: 1200 },
          { date: day3, value: 2000 }
        ]
      });
    });

    it("computes netAktBurned as difference of totalUaktBurnedForUact minus totalUaktReminted", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: 1000, totalUaktReminted: 200 } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 2000, totalUaktReminted: 500 } },
        { date: day3, lastBlock: { totalUaktBurnedForUact: 3500, totalUaktReminted: 1000 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(
        statsRepository,
        { totalUaktBurnedForUact: 3500, totalUaktReminted: 1000 },
        { totalUaktBurnedForUact: 2000, totalUaktReminted: 500 }
      );

      const result = await service.getGraphData("netAktBurned");

      expect(result).toEqual({
        currentValue: 2500,
        compareValue: 1500,
        snapshots: [
          { date: day1, value: 800 },
          { date: day2, value: 1500 },
          { date: day3, value: 2500 }
        ]
      });
    });

    it("computes dailyNetAktBurned as relative difference", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: 1000, totalUaktReminted: 200 } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 2000, totalUaktReminted: 500 } },
        { date: day3, lastBlock: { totalUaktBurnedForUact: 3500, totalUaktReminted: 1000 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(
        statsRepository,
        { totalUaktBurnedForUact: 3500, totalUaktReminted: 1000 },
        { totalUaktBurnedForUact: 2000, totalUaktReminted: 500 },
        { totalUaktBurnedForUact: 1000, totalUaktReminted: 200 }
      );

      const result = await service.getGraphData("dailyNetAktBurned");

      expect(result).toEqual({
        currentValue: 1000,
        compareValue: 700,
        snapshots: [
          { date: day1, value: 800 },
          { date: day2, value: 700 },
          { date: day3, value: 1000 }
        ]
      });
    });

    it("returns snapshot-derived values for outstandingAct", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { outstandingUact: 5000 } },
        { date: day2, lastBlock: { outstandingUact: 7500 } },
        { date: day3, lastBlock: { outstandingUact: 10000 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { outstandingUact: 10000 }, { outstandingUact: 7500 });

      const result = await service.getGraphData("outstandingAct");

      expect(result).toEqual({
        currentValue: 10000,
        compareValue: 7500,
        snapshots: [
          { date: day1, value: 5000 },
          { date: day2, value: 7500 },
          { date: day3, value: 10000 }
        ]
      });
    });

    it("returns snapshot-derived values for vaultAkt", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { vaultUakt: 3000 } },
        { date: day2, lastBlock: { vaultUakt: 4000 } },
        { date: day3, lastBlock: { vaultUakt: 5000 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { vaultUakt: 5000 }, { vaultUakt: 4000 });

      const result = await service.getGraphData("vaultAkt");

      expect(result).toEqual({
        currentValue: 5000,
        compareValue: 4000,
        snapshots: [
          { date: day1, value: 3000 },
          { date: day2, value: 4000 },
          { date: day3, value: 5000 }
        ]
      });
    });

    it("handles null BME field values as zero", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: null } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 500 } }
      ] as unknown as Day[]);
      mockBmeDashboardData(statsRepository, { totalUaktBurnedForUact: 500 });

      const result = await service.getGraphData("totalAktBurnedForAct");

      expect(result).toEqual({
        currentValue: 500,
        compareValue: 0,
        snapshots: [
          { date: day1, value: 0 },
          { date: day2, value: 500 }
        ]
      });
    });

    it("returns zeros when no snapshots exist for BME metric", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([]);
      mockBmeDashboardData(statsRepository);

      const result = await service.getGraphData("totalAktBurnedForAct");

      expect(result).toEqual({
        currentValue: 0,
        compareValue: 0,
        snapshots: []
      });
    });

    it("delegates collateralRatio to repository", async () => {
      const { service, statsRepository } = setup();

      statsRepository.findCollateralRatio.mockResolvedValue([
        { date: day1, collateralRatio: 1.5 },
        { date: day2, collateralRatio: 1.8 },
        { date: day3, collateralRatio: 2.0 }
      ]);
      mockBmeDashboardData(statsRepository, { collateralRatio: 2.0 });

      const result = await service.getGraphData("collateralRatio");

      expect(result).toEqual({
        currentValue: 2.0,
        compareValue: 1.8,
        snapshots: [
          { date: day1, value: 1.5 },
          { date: day2, value: 1.8 },
          { date: day3, value: 2.0 }
        ]
      });
      expect(statsRepository.findCollateralRatio).toHaveBeenCalledOnce();
    });

    it("appends latest block to snapshots when its date is after the last snapshot", async () => {
      const { service, statsRepository } = setup();

      const latestBlock = {
        datetime: new Date("2024-01-04T06:00:00Z"),
        totalUaktBurnedForUact: 900
      };

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { totalUaktBurnedForUact: 100 } },
        { date: day2, lastBlock: { totalUaktBurnedForUact: 300 } },
        { date: day3, lastBlock: { totalUaktBurnedForUact: 600 } }
      ] as unknown as Day[]);
      statsRepository.findLatestBlockWithAttributes.mockResolvedValue(latestBlock as unknown as Block);
      mockBmeDashboardData(statsRepository, { totalUaktBurnedForUact: 900 }, { totalUaktBurnedForUact: 600 });

      const result = await service.getGraphData("totalAktBurnedForAct");

      expect(result.snapshots).toHaveLength(4);
      expect(result.snapshots[3]).toEqual({ date: latestBlock.datetime, value: 900 });
    });

    it("uses getDashboardData for non-BME metric currentValue and compareValue", async () => {
      const { service, statsRepository } = setup();

      const latestBlock = {
        datetime: new Date("2024-01-03T12:00:00Z"),
        height: 300,
        activeLeaseCount: 50,
        totalLeaseCount: 200,
        totalUAktSpent: 1000,
        totalUUsdcSpent: 1500,
        totalUActSpent: 500,
        totalUUsdSpent: 3000,
        activeCPU: 500,
        activeGPU: 10,
        activeMemory: 1024,
        activeEphemeralStorage: 2048,
        activePersistentStorage: 4096,
        isProcessed: true
      };

      const compareBlock = {
        datetime: new Date("2024-01-02T12:00:00Z"),
        height: 200,
        activeLeaseCount: 40,
        totalLeaseCount: 150,
        totalUAktSpent: 800,
        totalUUsdcSpent: 1200,
        totalUActSpent: 300,
        totalUUsdSpent: 2000,
        activeCPU: 400,
        activeGPU: 8,
        activeMemory: 800,
        activeEphemeralStorage: 1500,
        activePersistentStorage: 3000
      };

      const secondCompareBlock = {
        datetime: new Date("2024-01-01T12:00:00Z"),
        height: 100,
        totalLeaseCount: 100,
        totalUAktSpent: 500,
        totalUUsdcSpent: 800,
        totalUActSpent: 200,
        totalUUsdSpent: 1200
      };

      statsRepository.findLatestProcessedBlock.mockResolvedValue(latestBlock as unknown as Block);
      statsRepository.findFirstBlockSince.mockImplementation((since: Date) => {
        if (since < new Date("2024-01-02T00:00:00Z")) {
          return Promise.resolve(secondCompareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
        }
        return Promise.resolve(compareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
      });

      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        { date: day1, lastBlock: { activeCPU: 300 } },
        { date: day2, lastBlock: { activeCPU: 400 } },
        { date: day3, lastBlock: { activeCPU: 500 } }
      ] as unknown as Day[]);

      const result = await service.getGraphData("activeCPU");

      expect(result.currentValue).toBe(500);
      expect(result.compareValue).toBe(400);
      expect(result.snapshots).toHaveLength(3);
    });
  });

  describe("getDashboardData", () => {
    it("fails when no block has been processed yet", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findLatestProcessedBlock.mockResolvedValue(null);

      await expect(service.getDashboardData()).rejects.toThrow("No blocks stats found");
    });

    it("fails when no block was indexed in the last 24 hours before the latest one", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findLatestProcessedBlock.mockResolvedValue(LATEST_BLOCK);
      statsRepository.findFirstBlockSince.mockResolvedValue(null);

      await expect(service.getDashboardData()).rejects.toThrow("No block found since 2026-12-08T18:44:00.000Z");
    });

    it("fails when no block was indexed between 48 and 24 hours before the latest one", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findLatestProcessedBlock.mockResolvedValue(LATEST_BLOCK);
      statsRepository.findFirstBlockSince.mockImplementation(async since => (since >= COMPARE_BLOCK.datetime ? COMPARE_BLOCK : null));

      await expect(service.getDashboardData()).rejects.toThrow("No block found since 2026-12-07T18:44:00.000Z");
    });

    it("combines totalUUsdcSpent and totalUActSpent into totalUActSpent and dailyUActSpent", async () => {
      const { service, statsRepository } = setup();

      const latestBlock = {
        datetime: new Date("2024-01-03T12:00:00Z"),
        height: 300,
        activeLeaseCount: 50,
        totalLeaseCount: 200,
        totalUAktSpent: 1000,
        totalUUsdcSpent: 1500,
        totalUActSpent: 500,
        totalUUsdSpent: 3000,
        activeCPU: 500,
        activeGPU: 10,
        activeMemory: 1024,
        activeEphemeralStorage: 2048,
        activePersistentStorage: 4096,
        isProcessed: true
      };

      const compareBlock = {
        datetime: new Date("2024-01-02T12:00:00Z"),
        height: 200,
        activeLeaseCount: 40,
        totalLeaseCount: 150,
        totalUAktSpent: 800,
        totalUUsdcSpent: 1200,
        totalUActSpent: 300,
        totalUUsdSpent: 2000,
        activeCPU: 400,
        activeGPU: 8,
        activeMemory: 800,
        activeEphemeralStorage: 1500,
        activePersistentStorage: 3000
      };

      const secondCompareBlock = {
        datetime: new Date("2024-01-01T12:00:00Z"),
        height: 100,
        activeLeaseCount: 30,
        totalLeaseCount: 100,
        totalUAktSpent: 500,
        totalUUsdcSpent: 800,
        totalUActSpent: 200,
        totalUUsdSpent: 1200,
        activeCPU: 300,
        activeGPU: 5,
        activeMemory: 600,
        activeEphemeralStorage: 1000,
        activePersistentStorage: 2000
      };

      statsRepository.findLatestProcessedBlock.mockResolvedValue(latestBlock as unknown as Block);
      statsRepository.findFirstBlockSince.mockImplementation((since: Date) => {
        if (since < new Date("2024-01-02T00:00:00Z")) {
          return Promise.resolve(secondCompareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
        }
        return Promise.resolve(compareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
      });

      const result = await service.getDashboardData();

      expect(result.now.totalUActSpent).toBe(1500 + 500);
      expect(result.now.dailyUActSpent).toBe(1500 + 500 - (1200 + 300));
      expect(result.now.totalUUsdcSpent).toBe(1500 + 500);
      expect(result.now.dailyUUsdcSpent).toBe(1500 + 500 - (1200 + 300));
      expect(result.compare.totalUActSpent).toBe(1200 + 300);
      expect(result.compare.dailyUActSpent).toBe(1200 + 300 - (800 + 200));
      expect(result.compare.totalUUsdcSpent).toBe(1200 + 300);
      expect(result.compare.dailyUUsdcSpent).toBe(1200 + 300 - (800 + 200));
    });

    it("handles null totalUUsdcSpent and totalUActSpent as zero", async () => {
      const { service, statsRepository } = setup();

      const latestBlock = {
        datetime: new Date("2024-01-03T12:00:00Z"),
        height: 300,
        activeLeaseCount: 10,
        totalLeaseCount: 50,
        totalUAktSpent: 100,
        totalUUsdcSpent: null,
        totalUActSpent: null,
        totalUUsdSpent: 200,
        activeCPU: 100,
        activeGPU: 1,
        activeMemory: 512,
        activeEphemeralStorage: 1024,
        activePersistentStorage: 2048,
        isProcessed: true
      };

      const compareBlock = {
        datetime: new Date("2024-01-02T12:00:00Z"),
        height: 200,
        activeLeaseCount: 5,
        totalLeaseCount: 30,
        totalUAktSpent: 50,
        totalUUsdcSpent: 100,
        totalUActSpent: null,
        totalUUsdSpent: 100,
        activeCPU: 50,
        activeGPU: 0,
        activeMemory: 256,
        activeEphemeralStorage: 512,
        activePersistentStorage: 1024
      };

      const secondCompareBlock = {
        datetime: new Date("2024-01-01T12:00:00Z"),
        height: 100,
        activeLeaseCount: 0,
        totalLeaseCount: 10,
        totalUAktSpent: 0,
        totalUUsdcSpent: null,
        totalUActSpent: null,
        totalUUsdSpent: 0,
        activeCPU: 0,
        activeGPU: 0,
        activeMemory: 0,
        activeEphemeralStorage: 0,
        activePersistentStorage: 0
      };

      statsRepository.findLatestProcessedBlock.mockResolvedValue(latestBlock as unknown as Block);
      statsRepository.findFirstBlockSince.mockImplementation((since: Date) => {
        if (since < new Date("2024-01-02T00:00:00Z")) {
          return Promise.resolve(secondCompareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
        }
        return Promise.resolve(compareBlock) as unknown as ReturnType<typeof statsRepository.findFirstBlockSince>;
      });

      const result = await service.getDashboardData();

      expect(result.now.totalUActSpent).toBe(0);
      expect(result.now.dailyUActSpent).toBe(-100);
      expect(result.now.totalUUsdcSpent).toBe(0);
      expect(result.now.dailyUUsdcSpent).toBe(-100);
      expect(result.compare.totalUActSpent).toBe(100);
      expect(result.compare.dailyUActSpent).toBe(100);
      expect(result.compare.totalUUsdcSpent).toBe(100);
      expect(result.compare.dailyUUsdcSpent).toBe(100);
    });
  });

  describe("getGraphData for the frozen wallets", () => {
    it.each([
      "frozenWalletCount",
      "frozenByOwnerWalletCount",
      "frozenByUpgradeWalletCount",
      "frozenUakt",
      "frozenLiquidUakt",
      "frozenStakedUakt",
      "frozenUnbondingUakt",
      "frozenHeldUakt"
    ] as const)("returns %s from the stored frozen wallet days", async dataName => {
      const { service, statsRepository, frozenWalletStatsService } = setup();
      const graph = { currentValue: 5751, compareValue: 5750, snapshots: [{ date: new Date("2026-12-09T00:00:00.000Z"), value: 5751 }] };
      frozenWalletStatsService.getGraphData.mockResolvedValue(graph);

      const result = await service.getGraphData(dataName);

      expect(result).toEqual(graph);
      expect(frozenWalletStatsService.getGraphData).toHaveBeenCalledExactlyOnceWith(dataName);
      expect(statsRepository.findDailyBlockSnapshots).not.toHaveBeenCalled();
    });
  });

  describe("getGraphData for gpuUtilization", () => {
    const day1 = new Date("2026-11-09T00:00:00.000Z");
    const day2 = new Date("2026-11-10T00:00:00.000Z");

    it("reads the utilization from the chain database while the provider inventory flag is off", async () => {
      const { service, statsRepository, providerInventoryGraphDataService } = setup();
      statsRepository.findGpuUtilization.mockResolvedValue([
        aGpuUtilizationRow({ date: day1, gpuUtilization: 40 }),
        aGpuUtilizationRow({ date: day2, gpuUtilization: 55.5 })
      ]);

      const result = await service.getGraphData("gpuUtilization");

      expect(result).toEqual({
        currentValue: 55.5,
        compareValue: 40,
        snapshots: [
          { date: day1, value: 40 },
          { date: day2, value: 55.5 }
        ]
      });
      expect(providerInventoryGraphDataService.getGpuUtilization).not.toHaveBeenCalled();
    });

    it("reads the utilization from provider inventory while the flag is on", async () => {
      const { service, statsRepository, providerInventoryGraphDataService, featureFlagsService } = setup({ isProviderInventoryGraphDataEnabled: true });
      const graph = {
        currentValue: 62.5,
        compareValue: 50,
        snapshots: [
          { date: day1, value: 50 },
          { date: day2, value: 62.5 }
        ]
      };
      providerInventoryGraphDataService.getGpuUtilization.mockResolvedValue(graph);

      const result = await service.getGraphData("gpuUtilization");

      expect(result).toEqual(graph);
      expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA);
      expect(statsRepository.findGpuUtilization).not.toHaveBeenCalled();
    });

    it("falls back to the chain database and logs the route when provider inventory fails", async () => {
      const { service, statsRepository, providerInventoryGraphDataService, logger } = setup({ isProviderInventoryGraphDataEnabled: true });
      const error = new Error("Provider inventory returned 500");
      providerInventoryGraphDataService.getGpuUtilization.mockRejectedValue(error);
      statsRepository.findGpuUtilization.mockResolvedValue([aGpuUtilizationRow({ date: day1, gpuUtilization: 40 })]);

      const result = await service.getGraphData("gpuUtilization");

      expect(result).toEqual({ currentValue: 40, compareValue: 0, snapshots: [{ date: day1, value: 40 }] });
      expect(logger.warn).toHaveBeenCalledWith({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route: "/v1/graph-data/gpuUtilization", error });
    });

    function aGpuUtilizationRow(overrides: { date: Date; gpuUtilization: number }) {
      return { cpuUtilization: 0, cpu: 0, gpu: 0, provider_count: 1, node_count: 1, ...overrides };
    }
  });

  describe("getGraphData for the sink totals", () => {
    const day1 = new Date("2026-11-09");
    const day2 = new Date("2026-11-10");
    const day3 = new Date("2026-11-11");

    it.each([
      { dataName: "sinkMintedUakt", values: [100, 300, 600], currentValue: 600, compareValue: 300 },
      { dataName: "dailySinkMintedUakt", values: [100, 200, 300], currentValue: 300, compareValue: 200 },
      { dataName: "sinkMintedTransfers", values: [1, 3, 6], currentValue: 6, compareValue: 3 },
      { dataName: "dailySinkMintedTransfers", values: [1, 2, 3], currentValue: 3, compareValue: 2 },
      { dataName: "sinkPendingUakt", values: [10, 11, 12], currentValue: 12, compareValue: 11 },
      { dataName: "sinkVoidedUakt", values: [20, 21, 22], currentValue: 22, compareValue: 21 },
      { dataName: "sinkRefundPendingUakt", values: [30, 31, 32], currentValue: 32, compareValue: 31 },
      { dataName: "sinkRefundedUakt", values: [40, 41, 42], currentValue: 42, compareValue: 41 },
      { dataName: "sinkUniqueSenders", values: [5, 8, 13], currentValue: 13, compareValue: 8 }
    ] as const)("returns $dataName from the daily sink totals", async ({ dataName, values, currentValue, compareValue }) => {
      const { service, statsRepository } = setup();
      const firstDay = sinkTotals({
        date: day1,
        mintedUakt: 100,
        mintedTransfers: 1,
        pendingUakt: 10,
        voidedUakt: 20,
        refundPendingUakt: 30,
        refundedUakt: 40,
        uniqueSenders: 5
      });
      const secondDay = sinkTotals({
        date: day2,
        mintedUakt: 300,
        mintedTransfers: 3,
        pendingUakt: 11,
        voidedUakt: 21,
        refundPendingUakt: 31,
        refundedUakt: 41,
        uniqueSenders: 8
      });
      const thirdDay = sinkTotals({
        date: day3,
        mintedUakt: 600,
        mintedTransfers: 6,
        pendingUakt: 12,
        voidedUakt: 22,
        refundPendingUakt: 32,
        refundedUakt: 42,
        uniqueSenders: 13
      });
      statsRepository.findSinkDailyTotals.mockResolvedValue([firstDay, secondDay, thirdDay]);
      statsRepository.findSinkDashboardData.mockResolvedValue({ now: thirdDay, compare: secondDay, secondCompare: firstDay });

      const result = await service.getGraphData(dataName);

      expect(result).toEqual({
        currentValue,
        compareValue,
        snapshots: [
          { date: day1, value: values[0] },
          { date: day2, value: values[1] },
          { date: day3, value: values[2] }
        ]
      });
    });

    it("returns no snapshots and zero values before any sink totals are indexed", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findSinkDailyTotals.mockResolvedValue([]);
      statsRepository.findSinkDashboardData.mockResolvedValue({ now: sinkTotals(), compare: sinkTotals(), secondCompare: sinkTotals() });

      const result = await service.getGraphData("dailySinkMintedUakt");

      expect(result).toEqual({ currentValue: 0, compareValue: 0, snapshots: [] });
    });

    it("reads the daily sink totals once for graphs requested within the cache window", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findSinkDailyTotals.mockResolvedValue([sinkTotals({ mintedUakt: 100, pendingUakt: 10 })]);
      statsRepository.findSinkDashboardData.mockResolvedValue({ now: sinkTotals(), compare: sinkTotals(), secondCompare: sinkTotals() });

      const minted = await service.getGraphData("sinkMintedUakt");
      const pending = await service.getGraphData("sinkPendingUakt");

      expect(minted.snapshots[0].value).toBe(100);
      expect(pending.snapshots[0].value).toBe(10);
      expect(statsRepository.findSinkDailyTotals).toHaveBeenCalledTimes(1);
      expect(statsRepository.findSinkDashboardData).toHaveBeenCalledTimes(1);
    });
  });

  describe("getGraphData for daily spend net of trial credits", () => {
    it("subtracts each day's trial credit spend from what was spent that day", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        dayEndingAtSpendTotal("2026-12-01", 1000),
        dayEndingAtSpendTotal("2026-12-02", 1600),
        dayEndingAtSpendTotal("2026-12-03", 2500)
      ]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([
        { date: "2026-12-01", uusdSpent: 50 },
        { date: "2026-12-02", uusdSpent: 150 },
        { date: "2026-12-03", uusdSpent: 400 }
      ]);

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.snapshots).toEqual([
        { date: new Date("2026-12-01"), value: 950 },
        { date: new Date("2026-12-02"), value: 450 },
        { date: new Date("2026-12-03"), value: 500 }
      ]);
      expect(statsRepository.findDailyBlockSnapshots).toHaveBeenCalledWith(["totalUUsdSpent"], { requireBme: undefined });
    });

    it("leaves out a day that has no trial credit figure yet", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([
        dayEndingAtSpendTotal("2026-12-01", 1000),
        dayEndingAtSpendTotal("2026-12-02", 1600),
        dayEndingAtSpendTotal("2026-12-03", 2500)
      ]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([{ date: "2026-12-02", uusdSpent: 150 }]);

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.snapshots).toEqual([{ date: new Date("2026-12-02"), value: 450 }]);
    });

    it("leaves out the day in progress", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([dayEndingAtSpendTotal("2026-12-02", 1600), dayEndingAtSpendTotal("2026-12-03", 2500)]);
      statsRepository.findLatestBlockWithAttributes.mockResolvedValue(
        Object.assign(mock<Block>(), { datetime: new Date("2026-12-04T06:00:00.000Z"), totalUUsdSpent: 2700 })
      );
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([{ date: "2026-12-03", uusdSpent: 400 }]);

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.snapshots).toEqual([{ date: new Date("2026-12-03"), value: 500 }]);
    });

    it("reports zero for a day whose trial credit figure exceeds what was spent", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([dayEndingAtSpendTotal("2026-12-02", 1600), dayEndingAtSpendTotal("2026-12-03", 1700)]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([{ date: "2026-12-03", uusdSpent: 250 }]);

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.snapshots).toEqual([{ date: new Date("2026-12-03"), value: 0 }]);
    });

    it("reads the trial credit figures of the network it runs on", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend({ network: "sandbox" });
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([]);

      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(trialCreditSpendDayRepository.findAllOf).toHaveBeenCalledWith("sandbox");
    });

    it("returns no snapshots when no day has a trial credit figure", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([dayEndingAtSpendTotal("2026-12-02", 1600)]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([]);

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.snapshots).toEqual([]);
    });

    it("reads the trial credit figures once for graphs requested within the cache window", async () => {
      const { service, statsRepository, trialCreditSpendDayRepository } = setupNetSpend();
      statsRepository.findDailyBlockSnapshots.mockResolvedValue([dayEndingAtSpendTotal("2026-12-02", 1600)]);
      trialCreditSpendDayRepository.findAllOf.mockResolvedValue([{ date: "2026-12-02", uusdSpent: 150 }]);

      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");
      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(trialCreditSpendDayRepository.findAllOf).toHaveBeenCalledTimes(1);
    });

    it("reports what was spent over the dashboard's last 24 hours, net of trial credit spend, as the current value", async () => {
      const trialCreditSpendByFirstHeight: Record<number, number> = { 5_001: 200, 12_001: 100, 1_001: 60, 2_001: 40 };
      const { service } = setupNetSpend({ trialCreditSpend: window => trialCreditSpendByFirstHeight[window.firstBlockHeight] });

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.currentValue).toBe(9_000 - 6_000 - 200 - 100);
      expect(result.compareValue).toBe(6_000 - 2_500 - 60 - 40);
    });

    it("prices the trial credit spend of each window day by day, at each day's AKT price", async () => {
      const { service, consoleTrialCreditSpendService, dayRepository } = setupNetSpend();

      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(dayRepository.getDaysAfter).toHaveBeenCalledWith(new Date("2026-12-07T00:00:00.000Z"));
      expect(consoleTrialCreditSpendService.sum.mock.calls.map(([window]) => window)).toEqual([
        { firstBlockHeight: 5_001, lastBlockHeight: 12_000, aktPrice: 0.6, startsAt: COMPARE_BLOCK.datetime, endsAt: new Date("2026-12-09T00:00:00.000Z") },
        { firstBlockHeight: 12_001, lastBlockHeight: 19_400, aktPrice: null, startsAt: new Date("2026-12-09T00:00:00.000Z"), endsAt: LATEST_BLOCK.datetime },
        {
          firstBlockHeight: 1_001,
          lastBlockHeight: 2_000,
          aktPrice: 0.5,
          startsAt: SECOND_COMPARE_BLOCK.datetime,
          endsAt: new Date("2026-12-08T00:00:00.000Z")
        },
        { firstBlockHeight: 2_001, lastBlockHeight: 5_000, aktPrice: 0.6, startsAt: new Date("2026-12-08T00:00:00.000Z"), endsAt: COMPARE_BLOCK.datetime }
      ]);
    });

    it("reports zero for a window whose trial credit spend exceeds what was spent", async () => {
      const { service } = setupNetSpend({ trialCreditSpend: () => 1_000_000 });

      const result = await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(result.currentValue).toBe(0);
      expect(result.compareValue).toBe(0);
    });

    it("measures the last 24 hours once for graphs requested within the cache window", async () => {
      const { service, consoleTrialCreditSpendService } = setupNetSpend();

      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");
      await service.getGraphData("dailyUUsdSpentNetOfTrialCredits");

      expect(consoleTrialCreditSpendService.sum).toHaveBeenCalledTimes(4);
    });

    function setupNetSpend(input: { network?: "mainnet" | "sandbox" | "testnet"; trialCreditSpend?: (window: SpendWindow) => number } = {}) {
      const mocks = setup({ network: input.network });
      const blocksSince = [SECOND_COMPARE_BLOCK, COMPARE_BLOCK];

      mocks.statsRepository.findDailyBlockSnapshots.mockResolvedValue([]);
      mocks.trialCreditSpendDayRepository.findAllOf.mockResolvedValue([]);
      mocks.statsRepository.findLatestProcessedBlock.mockResolvedValue(LATEST_BLOCK);
      mocks.statsRepository.findFirstBlockSince.mockImplementation(async since => blocksSince.find(block => block.datetime >= since) ?? null);
      mocks.dayRepository.getDaysAfter.mockResolvedValue([
        dayOfBlocks("2026-12-07", { firstBlockHeight: 1, lastBlockHeight: 2_000, aktPrice: 0.5 }),
        dayOfBlocks("2026-12-08", { firstBlockHeight: 2_001, lastBlockHeight: 12_000, aktPrice: 0.6 }),
        dayOfBlocks("2026-12-09", { firstBlockHeight: 12_001, lastBlockHeight: undefined, aktPrice: undefined })
      ]);
      mocks.consoleTrialCreditSpendService.sum.mockImplementation(async window => input.trialCreditSpend?.(window) ?? 0);

      return mocks;
    }
  });

  describe("getSinkDashboardData", () => {
    it("returns the current and previous sink totals with their change over 24 hours", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findSinkDashboardData.mockResolvedValue({
        now: {
          date: new Date("2026-11-11T12:00:00Z"),
          mintedUakt: 900,
          mintedTransfers: 9,
          pendingUakt: 50,
          pendingTransfers: 2,
          voidedUakt: 30,
          voidedTransfers: 3,
          refundPendingUakt: 20,
          refundPendingTransfers: 1,
          refundedUakt: 10,
          refundedTransfers: 4,
          uniqueSenders: 21,
          medianSecondsToMint: 162.5
        },
        compare: {
          date: new Date("2026-11-10T12:00:00Z"),
          mintedUakt: 600,
          mintedTransfers: 5,
          pendingUakt: 40,
          pendingTransfers: 6,
          voidedUakt: 7,
          voidedTransfers: 8,
          refundPendingUakt: 11,
          refundPendingTransfers: 12,
          refundedUakt: 13,
          refundedTransfers: 14,
          uniqueSenders: 15,
          medianSecondsToMint: null
        },
        secondCompare: sinkTotals({ date: new Date("2026-11-09T12:00:00Z"), mintedUakt: 100, mintedTransfers: 2 })
      });

      const result = await service.getSinkDashboardData();

      expect(result).toEqual({
        now: {
          date: "2026-11-11T12:00:00.000Z",
          mintedUakt: 900,
          dailyMintedUakt: 300,
          mintedTransfers: 9,
          dailyMintedTransfers: 4,
          pendingUakt: 50,
          pendingTransfers: 2,
          voidedUakt: 30,
          voidedTransfers: 3,
          refundPendingUakt: 20,
          refundPendingTransfers: 1,
          refundedUakt: 10,
          refundedTransfers: 4,
          uniqueSenders: 21,
          medianSecondsToMint: 162.5
        },
        compare: {
          date: "2026-11-10T12:00:00.000Z",
          mintedUakt: 600,
          dailyMintedUakt: 500,
          mintedTransfers: 5,
          dailyMintedTransfers: 3,
          pendingUakt: 40,
          pendingTransfers: 6,
          voidedUakt: 7,
          voidedTransfers: 8,
          refundPendingUakt: 11,
          refundPendingTransfers: 12,
          refundedUakt: 13,
          refundedTransfers: 14,
          uniqueSenders: 15,
          medianSecondsToMint: null
        }
      });
    });
  });

  describe("getSinkTransfers", () => {
    it("returns the requested page of transfers with the total number of transfers", async () => {
      const { service, statsRepository } = setup();
      statsRepository.countSinkTransfers.mockResolvedValue(42);
      statsRepository.findSinkTransfers.mockResolvedValue([
        sinkTransfer(),
        sinkTransfer({
          owner: "akash1second",
          height: 29448400,
          sequence: 2,
          recipient: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
          amountUakt: 2500000,
          status: "refund_pending",
          createdAt: new Date("2026-11-10T08:00:00Z"),
          statusHeight: 29448900,
          statusUpdatedAt: new Date("2026-11-10T08:50:00Z")
        })
      ]);

      const result = await service.getSinkTransfers({ skip: 20, limit: 2, sort: "largest" });

      expect(statsRepository.findSinkTransfers).toHaveBeenCalledWith({ skip: 20, limit: 2, sort: "largest" });
      expect(result).toEqual({
        count: 42,
        results: [
          {
            owner: "akash1first",
            height: 29448411,
            sequence: 1,
            recipient: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV",
            amountUakt: 975031000000,
            status: "minted",
            createdAt: "2026-11-11T12:00:00.000Z",
            statusHeight: 29448440,
            statusUpdatedAt: "2026-11-11T12:03:00.000Z"
          },
          {
            owner: "akash1second",
            height: 29448400,
            sequence: 2,
            recipient: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
            amountUakt: 2500000,
            status: "refund_pending",
            createdAt: "2026-11-10T08:00:00.000Z",
            statusHeight: 29448900,
            statusUpdatedAt: "2026-11-10T08:50:00.000Z"
          }
        ]
      });
    });

    it("returns no results when no transfer is indexed yet", async () => {
      const { service, statsRepository } = setup();
      statsRepository.countSinkTransfers.mockResolvedValue(0);
      statsRepository.findSinkTransfers.mockResolvedValue([]);

      const result = await service.getSinkTransfers({ skip: 0, limit: 20, sort: "latest" });

      expect(result).toEqual({ count: 0, results: [] });
    });
  });

  describe("getSinkUnbondings", () => {
    it("returns the summary and one entry per UTC day from the first to the last day with an amount", async () => {
      const { service, statsRepository } = setup();
      const summary = { unbondingUakt: 420, unbondingDelegators: 2, senders: 3, sendersWhoUnbonded: 2, sentUakt: 220, sentBySendersWhoUnbondedUakt: 160 };
      statsRepository.findSinkUnbondingSummary.mockResolvedValue(summary);
      statsRepository.findSinkUnbondingDailyAmounts.mockResolvedValue([
        { series: "sentToSolana", date: "2026-11-02", amountUakt: 220 },
        { series: "unbondStarted", date: "2026-10-31", amountUakt: 950 },
        { series: "unbondCompleting", date: "2026-11-02", amountUakt: 420 },
        { series: "cancelled", date: "2026-11-01", amountUakt: 30 },
        { series: "sentBySendersWhoUnbonded", date: "2026-11-02", amountUakt: 160 }
      ]);

      const result = await service.getSinkUnbondings();

      expect(result).toEqual({
        summary,
        daily: [
          { ...zeroUnbondingDay(), date: "2026-10-31", unbondStartedUakt: 950 },
          { ...zeroUnbondingDay(), date: "2026-11-01", cancelledUakt: 30 },
          { ...zeroUnbondingDay(), date: "2026-11-02", unbondCompletingUakt: 420, sentToSolanaUakt: 220, sentBySendersWhoUnbondedUakt: 160 }
        ],
        milestones: [],
        cohorts: []
      });
    });

    it("returns a single day when every amount falls on the same day", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findSinkUnbondingSummary.mockResolvedValue(zeroUnbondingSummary());
      statsRepository.findSinkUnbondingDailyAmounts.mockResolvedValue([{ series: "unbondStarted", date: "2026-11-13", amountUakt: 5 }]);

      const result = await service.getSinkUnbondings();

      expect(result.daily).toEqual([{ ...zeroUnbondingDay(), date: "2026-11-13", unbondStartedUakt: 5 }]);
    });

    it("returns no days when nothing is indexed yet", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findSinkUnbondingSummary.mockResolvedValue(zeroUnbondingSummary());
      statsRepository.findSinkUnbondingDailyAmounts.mockResolvedValue([]);

      const result = await service.getSinkUnbondings();

      expect(result).toEqual({ summary: zeroUnbondingSummary(), daily: [], milestones: [], cohorts: [] });
    });

    it("returns the AKT unbonded since each migration milestone", async () => {
      const { service, statsRepository } = setup({ sinkMigrationMilestones: MILESTONES });
      mockEmptyUnbondings(statsRepository);
      statsRepository.findSinkUnbondingMilestones.mockResolvedValue([
        { height: 100, datetime: new Date("2026-10-26T15:02:58Z"), unbondedUakt: 900, delegators: 7 },
        { height: 200, datetime: new Date("2026-11-02T15:02:58Z"), unbondedUakt: 600, delegators: 4 }
      ]);

      const result = await service.getSinkUnbondings();

      expect(statsRepository.findSinkUnbondingMilestones).toHaveBeenCalledWith([100, 200, 300]);
      expect(result.milestones).toEqual([
        { key: "announcement", label: "Announced", height: 100, date: "2026-10-26T15:02:58.000Z", unbondedSinceUakt: 900, delegatorsSince: 7 },
        { key: "voteClosed", label: "Vote passed", height: 200, date: "2026-11-02T15:02:58.000Z", unbondedSinceUakt: 600, delegatorsSince: 4 },
        { key: "upgrade", label: "Upgrade", height: 300, date: null, unbondedSinceUakt: 0, delegatorsSince: 0 }
      ]);
    });

    it("returns a null date for a milestone whose block is not indexed yet", async () => {
      const { service, statsRepository } = setup({ sinkMigrationMilestones: MILESTONES.slice(0, 1) });
      mockEmptyUnbondings(statsRepository);
      statsRepository.findSinkUnbondingMilestones.mockResolvedValue([{ height: 100, datetime: null, unbondedUakt: 0, delegators: 0 }]);

      const result = await service.getSinkUnbondings();

      expect(result.milestones).toEqual([{ key: "announcement", label: "Announced", height: 100, date: null, unbondedSinceUakt: 0, delegatorsSince: 0 }]);
    });

    it("returns one cohort per milestone reached before the first unbonding, with zeros for cohorts nobody is in", async () => {
      const { service, statsRepository } = setup({ sinkMigrationMilestones: MILESTONES });
      mockEmptyUnbondings(statsRepository);
      statsRepository.findSinkUnbondingCohorts.mockResolvedValue([
        { milestonesReached: 0, delegators: 5, unbondedUakt: 500, liquidUakt: 450, senders: 1, sentUakt: 20, sentFromLiquidUakt: 20 },
        { milestonesReached: 1, delegators: 3, unbondedUakt: 300, liquidUakt: 100, senders: 2, sentUakt: 150, sentFromLiquidUakt: 90 },
        { milestonesReached: 3, delegators: 9, unbondedUakt: 900, liquidUakt: 0, senders: 1, sentUakt: 10, sentFromLiquidUakt: 0 }
      ]);

      const result = await service.getSinkUnbondings();

      expect(statsRepository.findSinkUnbondingCohorts).toHaveBeenCalledWith([100, 200, 300]);
      expect(result.cohorts).toEqual([
        { firstUnbondedAfter: null, delegators: 5, unbondedUakt: 500, liquidUakt: 450, senders: 1, sentUakt: 20, sentFromLiquidUakt: 20 },
        { firstUnbondedAfter: "announcement", delegators: 3, unbondedUakt: 300, liquidUakt: 100, senders: 2, sentUakt: 150, sentFromLiquidUakt: 90 },
        { firstUnbondedAfter: "voteClosed", delegators: 0, unbondedUakt: 0, liquidUakt: 0, senders: 0, sentUakt: 0, sentFromLiquidUakt: 0 },
        { firstUnbondedAfter: "upgrade", delegators: 9, unbondedUakt: 900, liquidUakt: 0, senders: 1, sentUakt: 10, sentFromLiquidUakt: 0 }
      ]);
    });

    it("does not query milestones or cohorts on a network without migration milestones", async () => {
      const { service, statsRepository } = setup({ sinkMigrationMilestones: [] });
      mockEmptyUnbondings(statsRepository);

      await service.getSinkUnbondings();

      expect(statsRepository.findSinkUnbondingMilestones).not.toHaveBeenCalled();
      expect(statsRepository.findSinkUnbondingCohorts).not.toHaveBeenCalled();
    });

    const MILESTONES: SinkMigrationMilestone[] = [
      { key: "announcement", label: "Announced", height: 100 },
      { key: "voteClosed", label: "Vote passed", height: 200 },
      { key: "upgrade", label: "Upgrade", height: 300 }
    ];

    function mockEmptyUnbondings(statsRepository: ReturnType<typeof setup>["statsRepository"]) {
      statsRepository.findSinkUnbondingSummary.mockResolvedValue(zeroUnbondingSummary());
      statsRepository.findSinkUnbondingDailyAmounts.mockResolvedValue([]);
      statsRepository.findSinkUnbondingMilestones.mockResolvedValue([]);
      statsRepository.findSinkUnbondingCohorts.mockResolvedValue([]);
    }

    function zeroUnbondingSummary() {
      return { unbondingUakt: 0, unbondingDelegators: 0, senders: 0, sendersWhoUnbonded: 0, sentUakt: 0, sentBySendersWhoUnbondedUakt: 0 };
    }

    function zeroUnbondingDay() {
      return { unbondStartedUakt: 0, unbondCompletingUakt: 0, cancelledUakt: 0, sentToSolanaUakt: 0, sentBySendersWhoUnbondedUakt: 0 };
    }
  });

  describe("getBmeDashboardData", () => {
    it("returns dashboard data with computed daily values", async () => {
      const { service, statsRepository } = setup();

      mockBmeDashboardData(
        statsRepository,
        {
          totalUaktBurnedForUact: 1000,
          totalUactMinted: 500,
          totalUactBurnedForUakt: 200,
          totalUaktReminted: 100,
          outstandingUact: 800,
          vaultUakt: 5000,
          collateralRatio: 1.5
        },
        {
          totalUaktBurnedForUact: 700,
          totalUactMinted: 350,
          totalUactBurnedForUakt: 150,
          totalUaktReminted: 70,
          outstandingUact: 600,
          vaultUakt: 4000,
          collateralRatio: 1.4
        },
        {
          totalUaktBurnedForUact: 400,
          totalUactMinted: 200,
          totalUactBurnedForUakt: 100,
          totalUaktReminted: 40,
          outstandingUact: 400,
          vaultUakt: 3000,
          collateralRatio: 1.3
        }
      );

      const result = await service.getBmeDashboardData();

      expect(result.now.collateralRatio).toBe(1.5);
      expect(result.now.dailyAktBurnedForAct).toBe(300);
      expect(result.now.dailyActMinted).toBe(150);
      expect(result.now.dailyActBurnedForAkt).toBe(50);
      expect(result.now.dailyAktReminted).toBe(30);
      expect(result.now.netAktBurned).toBe(900);
      expect(result.now.dailyNetAktBurned).toBe(270);
      expect(result.compare.dailyAktBurnedForAct).toBe(300);
      expect(result.compare.dailyActMinted).toBe(150);
    });

    it("recalculates collateral ratio from AKT price when ratio is zero but vault and outstanding are positive", async () => {
      const { service, statsRepository, denomExchangeService } = setup();

      mockBmeDashboardData(statsRepository, { collateralRatio: 0, outstandingUact: 2000, vaultUakt: 1000 });
      denomExchangeService.getExchangeRateToUSD.mockResolvedValue({
        price: 4,
        volume: 0,
        marketCap: 0,
        marketCapRank: 0,
        priceChange24h: 0,
        priceChangePercentage24: 0
      });

      const result = await service.getBmeDashboardData();

      expect(result.now.collateralRatio).toBe(2);
      expect(denomExchangeService.getExchangeRateToUSD).toHaveBeenCalledWith("akash-network");
    });

    it("keeps collateral ratio as zero when AKT price fetch fails", async () => {
      const { service, statsRepository, denomExchangeService } = setup();

      mockBmeDashboardData(statsRepository, { collateralRatio: 0, outstandingUact: 2000, vaultUakt: 1000 });
      denomExchangeService.getExchangeRateToUSD.mockRejectedValue(new Error("API error"));

      const result = await service.getBmeDashboardData();

      expect(result.now.collateralRatio).toBe(0);
    });

    it("does not recalculate collateral ratio when outstandingUact is zero", async () => {
      const { service, statsRepository, denomExchangeService } = setup();

      mockBmeDashboardData(statsRepository, { collateralRatio: 0, outstandingUact: 0, vaultUakt: 1000 });

      const result = await service.getBmeDashboardData();

      expect(result.now.collateralRatio).toBe(0);
      expect(denomExchangeService.getExchangeRateToUSD).not.toHaveBeenCalled();
    });
  });

  describe("getLeasesDuration", () => {
    it("maps closed leases to durations with totals", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([buildClosedLease()]);

      const result = await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());

      expect(result).toEqual({
        leaseCount: 1,
        totalDurationInSeconds: 1209600,
        totalDurationInHours: 336,
        leases: [
          {
            dseq: "123",
            oseq: 1,
            gseq: 1,
            provider: "akash1provider",
            startHeight: 100,
            startDate: "2024-01-01T00:00:00.000Z",
            closedHeight: 300,
            closedDate: "2024-01-15T00:00:00.000Z",
            durationInBlocks: 200,
            durationInSeconds: 1209600,
            durationInHours: 336
          }
        ]
      });
    });

    it("sums the durations of every closed lease into the totals", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([
        buildClosedLease({ dseq: "1", createdAt: new Date("2024-01-01T00:00:00Z"), closedAt: new Date("2024-01-02T00:00:00Z") }),
        buildClosedLease({ dseq: "2", createdAt: new Date("2024-01-03T00:00:00Z"), closedAt: new Date("2024-01-03T12:00:00Z") })
      ]);

      const result = await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());

      expect(result).toMatchObject({
        leaseCount: 2,
        totalDurationInSeconds: 129600,
        totalDurationInHours: 36,
        leases: [
          { dseq: "1", durationInSeconds: 86400, durationInHours: 24 },
          { dseq: "2", durationInSeconds: 43200, durationInHours: 12 }
        ]
      });
    });

    it("asks the repository for one closed lease more than the result cap", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([]);
      const query = buildLeasesDurationQuery({ dseq: "123" });

      await service.getLeasesDuration("akash1owner", query);

      expect(statsRepository.findClosedLeases).toHaveBeenCalledWith("akash1owner", query, { limit: 2001 });
    });

    it("returns every closed lease when exactly 2000 match", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue(Array.from({ length: 2000 }, () => buildClosedLease()));

      const result = await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());

      expect(result.leaseCount).toBe(2000);
      expect(result.leases).toHaveLength(2000);
      expect(result.totalDurationInHours).toBe(2000 * 336);
    });

    it("rejects with a 400 when more than 2000 closed leases match", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue(Array.from({ length: 2001 }, () => buildClosedLease()));

      await expect(service.getLeasesDuration("akash1owner", buildLeasesDurationQuery())).rejects.toMatchObject({
        status: 400,
        message: "More than 2000 closed leases match. Narrow the date range or filter by dseq."
      });
    });

    it("serves a repeated owner and query from cache", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([]);

      await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());
      await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());

      expect(statsRepository.findClosedLeases).toHaveBeenCalledTimes(1);
    });

    it("distinguishes an owner containing '#' from a dseq filter", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([]);

      await service.getLeasesDuration("akash1owner#123", buildLeasesDurationQuery());
      await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery({ dseq: "123" }));

      expect(statsRepository.findClosedLeases).toHaveBeenCalledTimes(2);
    });

    it("fetches fresh results when the owner or query differs", async () => {
      const { service, statsRepository } = setup();
      statsRepository.findClosedLeases.mockResolvedValue([]);

      await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery());
      await service.getLeasesDuration("akash1owner", buildLeasesDurationQuery({ dseq: "123" }));
      await service.getLeasesDuration("akash1other", buildLeasesDurationQuery());

      expect(statsRepository.findClosedLeases).toHaveBeenCalledTimes(3);
    });
  });

  function buildLeasesDurationQuery(overrides?: Partial<LeasesDurationQuery>): LeasesDurationQuery {
    return {
      startDate: new Date("2024-01-01T00:00:00Z"),
      endDate: new Date("2024-02-01T00:00:00Z"),
      ...overrides
    };
  }

  function buildClosedLease(input: { dseq?: string; createdAt?: Date; closedAt?: Date } = {}) {
    return mock<Lease>({
      dseq: input.dseq ?? "123",
      oseq: 1,
      gseq: 1,
      providerAddress: "akash1provider",
      createdHeight: 100,
      closedHeight: 300,
      createdBlock: { datetime: input.createdAt ?? new Date("2024-01-01T00:00:00Z") },
      closedBlock: { datetime: input.closedAt ?? new Date("2024-01-15T00:00:00Z") }
    });
  }

  function sinkTransfer(overrides: Partial<SinkTransferRow> = {}): SinkTransferRow {
    return {
      owner: "akash1first",
      height: 29448411,
      sequence: 1,
      recipient: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV",
      amountUakt: 975031000000,
      status: "minted",
      createdAt: new Date("2026-11-11T12:00:00Z"),
      statusHeight: 29448440,
      statusUpdatedAt: new Date("2026-11-11T12:03:00Z"),
      ...overrides
    };
  }

  function sinkTotals(overrides: Partial<SinkDashboardTotalsRow> = {}): SinkDashboardTotalsRow {
    return {
      date: new Date("2026-11-11T12:00:00Z"),
      pendingUakt: 0,
      pendingTransfers: 0,
      mintedUakt: 0,
      mintedTransfers: 0,
      voidedUakt: 0,
      voidedTransfers: 0,
      refundPendingUakt: 0,
      refundPendingTransfers: 0,
      refundedUakt: 0,
      refundedTransfers: 0,
      uniqueSenders: 0,
      medianSecondsToMint: null,
      ...overrides
    };
  }

  function setup(
    input: {
      sinkMigrationMilestones?: SinkMigrationMilestone[];
      network?: "mainnet" | "sandbox" | "testnet";
      isProviderInventoryGraphDataEnabled?: boolean;
      isProviderInventoryNetworkCapacityEnabled?: boolean;
      providerUptimeGracePeriodMinutes?: number;
    } = {}
  ) {
    cacheEngine.clearAllKeyInCache();

    const statsRepository = mock<StatsRepository>();
    const cosmosHttpService = mock<CosmosHttpService>();
    const denomExchangeService = mock<DenomExchangeService>();
    const trialCreditSpendDayRepository = mock<TrialCreditSpendDayRepository>();
    const coreConfig = mockConfigService<CoreConfigService>({ NETWORK: input.network ?? "mainnet" });
    const consoleTrialCreditSpendService = mock<ConsoleTrialCreditSpendService>();
    const dayRepository = mock<DayRepository>();
    const frozenWalletStatsService = mock<FrozenWalletStatsService>();
    const providerInventoryGraphDataService = mock<ProviderInventoryGraphDataService>();
    const featureFlagsService = mock<FeatureFlagsService>();
    featureFlagsService.isEnabled.mockImplementation(
      flag =>
        (flag === FeatureFlags.PROVIDER_INVENTORY_GRAPH_DATA && !!input.isProviderInventoryGraphDataEnabled) ||
        (flag === FeatureFlags.PROVIDER_INVENTORY_NETWORK_CAPACITY && !!input.isProviderInventoryNetworkCapacityEnabled)
    );
    const providerInventoryCapacityHttpService = mock<ProviderInventoryCapacityHttpService>();
    const logger = mock<LoggerService>();

    statsRepository.findActiveProvidersWithSnapshots.mockResolvedValue([]);

    const service = new StatsService(
      statsRepository,
      cosmosHttpService,
      denomExchangeService,
      input.sinkMigrationMilestones ?? [],
      trialCreditSpendDayRepository,
      coreConfig,
      consoleTrialCreditSpendService,
      dayRepository,
      frozenWalletStatsService,
      providerInventoryGraphDataService,
      new ProviderInventoryDelegationService(featureFlagsService, () => logger),
      providerInventoryCapacityHttpService,
      mock<DashboardConfig>({ PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: input.providerUptimeGracePeriodMinutes ?? 180 })
    );

    return {
      service,
      statsRepository,
      cosmosHttpService,
      denomExchangeService,
      trialCreditSpendDayRepository,
      consoleTrialCreditSpendService,
      dayRepository,
      frozenWalletStatsService,
      providerInventoryGraphDataService,
      providerInventoryCapacityHttpService,
      featureFlagsService,
      logger
    };
  }

  function mockBmeDashboardData(
    statsRepository: ReturnType<typeof setup>["statsRepository"],
    nowOverrides: Record<string, number> = {},
    compareOverrides: Record<string, number> = {},
    secondCompareOverrides: Record<string, number> = {}
  ) {
    const emptyRow = {
      datetime: new Date("2024-01-03T12:00:00Z"),
      outstandingUact: 0,
      vaultUakt: 0,
      collateralRatio: 0,
      totalUaktBurnedForUact: 0,
      totalUactMinted: 0,
      totalUactBurnedForUakt: 0,
      totalUaktReminted: 0
    };
    statsRepository.findBmeDashboardData.mockResolvedValue({
      now: { ...emptyRow, ...nowOverrides },
      compare: { ...emptyRow, datetime: new Date("2024-01-02T12:00:00Z"), ...compareOverrides },
      secondCompare: { ...emptyRow, datetime: new Date("2024-01-01T12:00:00Z"), ...secondCompareOverrides }
    });
  }
});

const LATEST_BLOCK = Object.assign(mock<Block>(), { height: 19_400, datetime: new Date("2026-12-09T18:44:00.000Z"), totalUUsdSpent: 9_000 });
const COMPARE_BLOCK = Object.assign(mock<Block>(), { height: 5_000, datetime: new Date("2026-12-08T18:44:00.000Z"), totalUUsdSpent: 6_000 });
const SECOND_COMPARE_BLOCK = Object.assign(mock<Block>(), { height: 1_000, datetime: new Date("2026-12-07T18:44:00.000Z"), totalUUsdSpent: 2_500 });

function dayOfBlocks(date: string, blocks: Pick<Day, "firstBlockHeight" | "lastBlockHeight" | "aktPrice">) {
  return Object.assign(mock<Day>(), { date: new Date(date), ...blocks });
}

function dayEndingAtSpendTotal(date: string, totalUUsdSpent: number) {
  return Object.assign(mock<Day>(), { date: new Date(date), lastBlock: Object.assign(mock<Block>(), { totalUUsdSpent }) });
}
