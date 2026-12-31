import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { cacheEngine } from "@src/caching/helpers";
import type { ProviderConfig } from "@src/provider/providers/config.provider";
import type {
  ProviderInventoryHistoryHttpService,
  ResourceUsage
} from "@src/provider/services/provider-inventory-history-http/provider-inventory-history-http.service";
import { NETWORK_HISTORY_START_DATE, ProviderInventoryGraphDataService } from "./provider-inventory-graph-data.service";

import { createGpuDailyStats, createProviderDailyStats } from "@test/seeders/provider-daily-stats.seeder";

describe(ProviderInventoryGraphDataService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("getProviderGraphData", () => {
    it("asks for every day since mainnet-2 genesis up to today, counting providers seen within the uptime grace", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z", graceMinutes: 120 });
      historyHttpService.findProviderDailyStats.mockResolvedValue([]);

      await service.getProviderGraphData("count");

      expect(NETWORK_HISTORY_START_DATE).toBe("2021-03-08");
      expect(historyHttpService.findProviderDailyStats).toHaveBeenCalledExactlyOnceWith({ from: "2021-03-08", to: "2026-12-20", dayEndGraceMinutes: 120 });
    });

    it("returns the daily totals in the legacy graph shape", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([
        aProviderDay({ date: "2026-12-19", providerCount: 80, activeCpu: 10 }),
        aProviderDay({ date: "2026-12-20", providerCount: 83, activeCpu: 20 })
      ]);

      expect(await service.getProviderGraphData("count")).toEqual({
        currentValue: 83,
        compareValue: 80,
        snapshots: [
          { date: "2026-12-19T00:00:00.000Z", value: 80 },
          { date: "2026-12-20T00:00:00.000Z", value: 83 }
        ],
        now: { count: 83, cpu: 22, gpu: 3, memory: 3, storage: 6 },
        compare: { count: 80, cpu: 12, gpu: 3, memory: 3, storage: 6 }
      });
    });

    it("fetches the days once for every metric while they are cached", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([aProviderDay({ date: "2026-12-19" }), aProviderDay({ date: "2026-12-20" })]);

      await service.getProviderGraphData("count");
      await service.getProviderGraphData("cpu");

      expect(historyHttpService.findProviderDailyStats).toHaveBeenCalledTimes(1);
    });

    it("drops today during the first minutes after midnight UTC", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T00:05:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([
        aProviderDay({ date: "2026-12-18", providerCount: 1 }),
        aProviderDay({ date: "2026-12-19", providerCount: 2 }),
        aProviderDay({ date: "2026-12-20", providerCount: 3 })
      ]);

      expect((await service.getProviderGraphData("count")).currentValue).toBe(2);
    });
  });

  describe("getGpuUtilization", () => {
    it("asks for the days of providers with a gpu node since mainnet-2 genesis, without an uptime grace", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([]);

      await service.getGpuUtilization();

      expect(historyHttpService.findProviderDailyStats).toHaveBeenCalledExactlyOnceWith({ from: "2021-03-08", to: "2026-12-20", gpuProvidersOnly: true });
    });

    it("reports leased and pending gpus as a share of all gpus, rounded to two decimals", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([
        aProviderDay({ date: "2026-12-17", gpu: { active: 0, pending: 0, available: 0 } }),
        aProviderDay({ date: "2026-12-18", gpu: { active: 1, pending: 0, available: 2 } }),
        aProviderDay({ date: "2026-12-19", gpu: { active: 1, pending: 1, available: 2 } }),
        aProviderDay({ date: "2026-12-20", gpu: { active: 50, pending: 12.5, available: 37.5 } })
      ]);

      expect(await service.getGpuUtilization()).toEqual({
        currentValue: 62.5,
        compareValue: 50,
        snapshots: [
          { date: new Date("2026-12-17T00:00:00.000Z"), value: 0 },
          { date: new Date("2026-12-18T00:00:00.000Z"), value: 33.33 },
          { date: new Date("2026-12-19T00:00:00.000Z"), value: 50 },
          { date: new Date("2026-12-20T00:00:00.000Z"), value: 62.5 }
        ]
      });
    });

    it("reports zero when no day is known", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([]);

      expect(await service.getGpuUtilization()).toEqual({ currentValue: 0, compareValue: 0, snapshots: [] });
    });

    it("fetches the days once while they are cached", async () => {
      const { service, historyHttpService } = setup({ now: "2026-12-20T12:00:00.000Z" });
      historyHttpService.findProviderDailyStats.mockResolvedValue([]);

      await service.getGpuUtilization();
      await service.getGpuUtilization();

      expect(historyHttpService.findProviderDailyStats).toHaveBeenCalledTimes(1);
    });
  });

  describe("getGpuBreakdown", () => {
    const window = { startDate: "2026-12-01", endDate: "2026-12-20" };

    it("returns the gpu rows of the window in the legacy breakdown shape", async () => {
      const { service, historyHttpService } = setup();
      historyHttpService.findGpuDailyStats.mockResolvedValue([
        createGpuDailyStats({
          date: "2026-12-01",
          vendor: "nvidia",
          model: "h100",
          providerCount: 2,
          nodeCount: 3,
          totalGpus: 24,
          leasedGpus: 15,
          utilization: 62.5
        })
      ]);

      const rows = await service.getGpuBreakdown({ ...window, vendor: "nvidia", model: "h100" });

      expect(rows).toEqual([
        {
          date: new Date("2026-12-01T00:00:00.000Z"),
          vendor: "nvidia",
          model: "h100",
          providerCount: 2,
          nodeCount: 3,
          totalGpus: 24,
          leasedGpus: 15,
          gpuUtilization: 62.5
        }
      ]);
      expect(Object.keys(rows[0])).toEqual(["date", "vendor", "model", "providerCount", "nodeCount", "totalGpus", "leasedGpus", "gpuUtilization"]);
      expect(historyHttpService.findGpuDailyStats).toHaveBeenCalledExactlyOnceWith({ from: "2026-12-01", to: "2026-12-20", vendor: "nvidia", model: "h100" });
    });

    it("serves a repeated query from cache", async () => {
      const { service, historyHttpService } = setup();
      historyHttpService.findGpuDailyStats.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });
      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });

      expect(historyHttpService.findGpuDailyStats).toHaveBeenCalledTimes(1);
    });

    it("fetches fresh rows when the filters or the window differ", async () => {
      const { service, historyHttpService } = setup();
      historyHttpService.findGpuDailyStats.mockResolvedValue([]);

      await service.getGpuBreakdown({ ...window });
      await service.getGpuBreakdown({ ...window, vendor: "nvidia" });
      await service.getGpuBreakdown({ ...window, model: "nvidia" });
      await service.getGpuBreakdown({ ...window, startDate: "2026-12-02" });
      await service.getGpuBreakdown({ ...window, endDate: "2026-12-19" });

      expect(historyHttpService.findGpuDailyStats).toHaveBeenCalledTimes(5);
    });

    it("keeps up to fifty breakdowns cached", async () => {
      const { service, historyHttpService } = setup();
      historyHttpService.findGpuDailyStats.mockResolvedValue([]);
      const models = Array.from({ length: 51 }, (_, index) => `model-${index}`);

      for (const model of models.slice(0, 50)) await service.getGpuBreakdown({ ...window, model });
      await service.getGpuBreakdown({ ...window, model: models[0] });
      expect(historyHttpService.findGpuDailyStats).toHaveBeenCalledTimes(50);

      await service.getGpuBreakdown({ ...window, model: models[50] });
      await service.getGpuBreakdown({ ...window, model: models[1] });
      expect(historyHttpService.findGpuDailyStats).toHaveBeenCalledTimes(52);
    });
  });

  function aProviderDay(overrides: { date: string; providerCount?: number; activeCpu?: number; gpu?: ResourceUsage }) {
    const oneOfEach = { active: 1, pending: 1, available: 1 };

    return createProviderDailyStats({
      date: overrides.date,
      providerCount: overrides.providerCount ?? 1,
      cpu: { active: overrides.activeCpu ?? 1, pending: 1, available: 1 },
      gpu: overrides.gpu ?? oneOfEach,
      memory: oneOfEach,
      ephemeralStorage: oneOfEach,
      persistentStorage: oneOfEach
    });
  }

  function setup(input: { now?: string; graceMinutes?: number } = {}) {
    cacheEngine.clearAllKeyInCache();
    if (input.now) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(input.now));
    }
    const historyHttpService = mock<ProviderInventoryHistoryHttpService>();
    const config = mock<ProviderConfig>({ PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: input.graceMinutes ?? 180 });
    const service = new ProviderInventoryGraphDataService(historyHttpService, config);

    return { service, historyHttpService };
  }
});
