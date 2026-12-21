import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { GpuPriceStats } from "@src/http-schemas/gpu-prices.schema";
import { GpuPricesService } from "@src/services/gpu-prices/gpu-prices.service";

const STATS: GpuPriceStats = { count: 2, gpuUnits: 3, min: 1, p25: 1.25, median: 1.5, p75: 1.75, max: 2, weightedAverage: 1.6 };

describe("gpuPricesRouter", () => {
  describe("GET /v1/gpu-prices/history", () => {
    it("reads the 30 days up to today by default and answers them with the window", async () => {
      const { app, gpuPrices } = setup();
      vi.useFakeTimers({ now: new Date("2026-12-21T12:00:00.000Z"), toFake: ["Date"] });
      gpuPrices.history.mockResolvedValue([{ date: "2026-12-20", leases: null, bids: STATS }]);

      const response = await app.request("/v1/gpu-prices/history?model=nvidia/h100/ram/80Gi");
      vi.useRealTimers();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { model: "nvidia/h100/ram/80Gi", from: "2026-11-22", to: "2026-12-21", days: [{ date: "2026-12-20", leases: null, bids: STATS }] }
      });
      expect(gpuPrices.history).toHaveBeenCalledWith({ model: "nvidia/h100/ram/80Gi", from: "2026-11-22", to: "2026-12-21" });
    });

    it("reads 30 days up to a given end, and a given window as is", async () => {
      const { app, gpuPrices } = setup();
      gpuPrices.history.mockResolvedValue([]);

      await app.request("/v1/gpu-prices/history?model=nvidia/a100&to=2026-03-01");
      await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=2025-12-01&to=2026-12-01");

      expect(gpuPrices.history).toHaveBeenNthCalledWith(1, { model: "nvidia/a100", from: "2026-01-31", to: "2026-03-01" });
      expect(gpuPrices.history).toHaveBeenNthCalledWith(2, { model: "nvidia/a100", from: "2025-12-01", to: "2026-12-01" });
    });

    it("reads a window of a single day", async () => {
      const { app, gpuPrices } = setup();
      gpuPrices.history.mockResolvedValue([]);

      const response = await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=2026-12-01&to=2026-12-01");

      expect(response.status).toBe(200);
      expect(gpuPrices.history).toHaveBeenCalledWith({ model: "nvidia/a100", from: "2026-12-01", to: "2026-12-01" });
    });

    it("rejects a missing model, a malformed, pre-1970 or year-9999 date, a reversed window and one longer than 366 days", async () => {
      const { app, gpuPrices } = setup();

      expect((await app.request("/v1/gpu-prices/history")).status).toBe(400);
      expect((await app.request("/v1/gpu-prices/history?model=%00")).status).toBe(400);
      expect((await app.request("/v1/gpu-prices/history?model=nvidia%20a100")).status).toBe(400);
      expect((await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=yesterday")).status).toBe(400);
      expect((await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=1969-12-31")).status).toBe(400);
      expect((await app.request("/v1/gpu-prices/history?model=nvidia/a100&to=9999-12-31")).status).toBe(400);
      const reversed = await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=2026-12-02&to=2026-12-01");
      expect(reversed.status).toBe(400);
      expect(await reversed.json()).toEqual(expect.objectContaining({ message: "`from` must not be after `to`" }));
      const tooLong = await app.request("/v1/gpu-prices/history?model=nvidia/a100&from=2025-11-29&to=2026-11-30");
      expect(tooLong.status).toBe(400);
      expect(await tooLong.json()).toEqual(expect.objectContaining({ message: "The window spans at most 366 days" }));
      expect(gpuPrices.history).not.toHaveBeenCalled();
    });
  });

  describe("GET /v1/gpu-prices/models", () => {
    it("lists every gpu with its last day of prices", async () => {
      const { app, gpuPrices } = setup();
      const model = {
        model: "nvidia/h100/ram/80Gi",
        vendor: "nvidia",
        name: "h100",
        ram: "80Gi",
        interface: null,
        firstDate: "2024-03-01",
        latest: { date: "2026-12-20", leases: STATS, bids: STATS }
      };
      gpuPrices.models.mockResolvedValue([model]);

      const response = await app.request("/v1/gpu-prices/models");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { models: [model] } });
    });
  });

  function setup() {
    const gpuPrices = mock<GpuPricesService>();
    container.registerInstance(GpuPricesService, gpuPrices);
    return { app: createApp("api"), gpuPrices };
  }
});
