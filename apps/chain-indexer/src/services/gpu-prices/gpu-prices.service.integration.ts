import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { GpuDailyPrices } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { GpuPricesService } from "@src/services/gpu-prices/gpu-prices.service";

const H100 = { gpu: "nvidia/h100/ram/80Gi", vendor: "nvidia", model: "h100", ram: "80Gi", interface: null };
const A100 = { gpu: "nvidia/a100/interface/sxm", vendor: "nvidia", model: "a100", ram: null, interface: "sxm" };

describe(GpuPricesService.name, () => {
  describe("history", () => {
    it("answers the gpu's days in the window oldest first, with the leases and bids of each", async () => {
      const { service } = await setup({
        rows: [
          { ...H100, date: "2026-11-30", kind: "bid", price: 9 },
          { ...H100, date: "2026-12-01", kind: "bid", price: 1 },
          { ...H100, date: "2026-12-01", kind: "lease", price: 2 },
          { ...H100, date: "2026-12-03", kind: "lease", price: 3 },
          { ...H100, date: "2026-12-04", kind: "bid", price: 9 },
          { ...A100, date: "2026-12-02", kind: "bid", price: 9 }
        ]
      });

      const days = await service.history({ model: H100.gpu, from: "2026-12-01", to: "2026-12-03" });

      expect(days).toEqual([
        { date: "2026-12-01", leases: statsOf(2), bids: statsOf(1) },
        { date: "2026-12-03", leases: statsOf(3), bids: null }
      ]);
    });

    it("rounds every price to a millionth of a dollar", async () => {
      const { service } = await setup({
        rows: [
          { ...H100, date: "2026-12-01", kind: "bid", price: 0.8999999999999999 },
          { ...H100, date: "2026-12-02", kind: "bid", price: 1.0000004 }
        ]
      });

      const days = await service.history({ model: H100.gpu, from: "2026-12-01", to: "2026-12-02" });

      expect(days.map(day => day.bids)).toEqual([statsOf(0.9), statsOf(1)]);
    });

    it("answers no days for a gpu it never priced", async () => {
      const { service } = await setup({ rows: [{ ...H100, date: "2026-12-01", kind: "bid", price: 1 }] });

      expect(await service.history({ model: "nvidia/b200", from: "2026-12-01", to: "2026-12-01" })).toEqual([]);
    });
  });

  describe("models", () => {
    it("lists each gpu by key with its first day and the prices of its last day", async () => {
      const { service } = await setup({
        rows: [
          { ...H100, date: "2026-11-01", kind: "lease", price: 9 },
          { ...H100, date: "2026-12-01", kind: "bid", price: 1 },
          { ...H100, date: "2026-12-01", kind: "lease", price: 2 },
          { ...A100, date: "2026-10-01", kind: "bid", price: 4 }
        ]
      });

      expect(await service.models()).toEqual([
        {
          model: A100.gpu,
          vendor: "nvidia",
          name: "a100",
          ram: null,
          interface: "sxm",
          firstDate: "2026-10-01",
          latest: { date: "2026-10-01", leases: null, bids: statsOf(4) }
        },
        {
          model: H100.gpu,
          vendor: "nvidia",
          name: "h100",
          ram: "80Gi",
          interface: null,
          firstDate: "2026-11-01",
          latest: { date: "2026-12-01", leases: statsOf(2), bids: statsOf(1) }
        }
      ]);
    });

    it("lists no gpu before the first day is folded", async () => {
      const { service } = await setup({ rows: [] });

      expect(await service.models()).toEqual([]);
    });
  });

  function statsOf(price: number) {
    return { count: 2, gpuUnits: 3, min: price, p25: price, median: price, p75: price, max: price, weightedAverage: price };
  }

  async function setup(input: {
    rows: { gpu: string; vendor: string; model: string; ram: string | null; interface: string | null; date: string; kind: "lease" | "bid"; price: number }[];
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(GpuDailyPrices);
    if (input.rows.length) {
      await db.insert(GpuDailyPrices).values(input.rows.map(({ price, ...row }) => ({ ...row, ...statsOf(price) })));
    }
    return { service: new GpuPricesService(db) };
  }
});
