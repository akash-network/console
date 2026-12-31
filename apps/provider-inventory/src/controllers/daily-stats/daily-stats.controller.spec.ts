import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { GpuDailyTotals, ProviderDailyStatsRepository, ProviderDailyTotals } from "@src/repositories/provider-daily-stats/provider-daily-stats.repository";
import { DailyStatsController } from "./daily-stats.controller";

const USAGE = { active: 1, pending: 2, available: 3 };

describe(DailyStatsController.name, () => {
  describe("getProviderDailyStats", () => {
    it("answers with the daily totals for the requested window and options", async () => {
      const { controller, repository } = setup();
      const day: ProviderDailyTotals = {
        date: "2026-01-01",
        providerCount: 2,
        nodeCount: 3,
        gpuNodeCount: 1,
        leaseCount: 4,
        deploymentCount: 4,
        cpu: USAGE,
        gpu: USAGE,
        memory: USAGE,
        ephemeralStorage: USAGE,
        persistentStorage: USAGE
      };
      repository.findProviderDailyTotals.mockResolvedValue([day]);
      const request = { from: "2026-01-01", to: "2026-01-02", dayEndGraceMinutes: 180, gpuProvidersOnly: true };

      const response = await controller.getProviderDailyStats(request);

      expect(response).toEqual({ data: [day] });
      expect(repository.findProviderDailyTotals).toHaveBeenCalledWith(request);
    });
  });

  describe("getGpuDailyStats", () => {
    it("answers with the daily gpu totals for the requested window and filters", async () => {
      const { controller, repository } = setup();
      const model: GpuDailyTotals = {
        date: "2026-01-01",
        vendor: "nvidia",
        model: "h100",
        providerCount: 1,
        nodeCount: 1,
        totalGpus: 8,
        leasedGpus: 4,
        utilization: 50
      };
      repository.findGpuDailyTotals.mockResolvedValue([model]);
      const request = { from: "2026-01-01", to: "2026-01-02", vendor: "nvidia", model: "h100" };

      const response = await controller.getGpuDailyStats(request);

      expect(response).toEqual({ data: [model] });
      expect(repository.findGpuDailyTotals).toHaveBeenCalledWith(request);
    });
  });

  function setup() {
    const repository = mock<ProviderDailyStatsRepository>();
    const controller = new DailyStatsController(repository);
    return { controller, repository };
  }
});
