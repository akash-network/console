import { asc, eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import {
  Accounts,
  Bids,
  DailyPrices,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  GpuDailyPrices,
  GpuPriceFoldedDays,
  IndexerState,
  Leases,
  Messages,
  MessageTypes,
  NetworkRollups
} from "@src/db/schema";
import { FOLD_BATCH_DAYS, GpuPricesJob } from "@src/jobs/gpu-prices/gpu-prices.job";
import { ModuleResetService } from "@src/pipeline/module-replay/module-reset.service";
import { replayStream } from "@src/pipeline/modules";
import type { EnvConfig } from "@src/providers/app-config.provider";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const IBC_USDC = "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1";
const H100_80GI = { vendor: "nvidia", model: "h100/ram/80Gi" };
const PRICING_BOT = "akash1pricingbot";

interface GpuRequest {
  vendor: string | null;
  model: string | null;
  units?: number;
  count?: number;
  cpuUnits?: number;
}

interface BidOffer {
  attributes: string[];
  units?: string;
  version?: "v1beta3" | "v1beta4" | "v1beta5";
  provider?: string;
}

interface OrderInput {
  owner?: string;
  dseq?: string;
  gpus: GpuRequest[];
  bids?: { height: number; price: string; denom?: string; offer?: BidOffer }[];
  lease?: { height: number; price: string; denom?: string };
}

describe(GpuPricesJob.name, () => {
  it("folds each closed day's bids and leases into percentiles and a gpu-weighted average in USD per gpu per hour", async () => {
    const { job, readPrices, readFoldedDays, logger } = await setup({
      days: [
        { date: "2026-12-01", closeHeight: 100, aktPrice: "1.5" },
        { date: "2026-12-02", closeHeight: 200, aktPrice: "2" }
      ],
      orders: [
        { gpus: [H100_80GI], bids: [{ height: 1, price: "1000" }] },
        { gpus: [{ vendor: "NVIDIA", model: "H100/ram/80Gi" }], bids: [{ height: 50, price: "2000", denom: IBC_USDC }] },
        {
          gpus: [
            { ...H100_80GI, count: 2 },
            { vendor: null, model: null, units: 0 }
          ],
          bids: [{ height: 60, price: "6000" }],
          lease: { height: 101, price: "6000" }
        },
        { gpus: [H100_80GI], bids: [{ height: 100, price: "4000", denom: "uakt" }] },
        { gpus: [{ vendor: "nvidia", model: "a100/interface/sxm" }], bids: [{ height: 150, price: "500", denom: "uakt" }] }
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readPrices()).toEqual([
      {
        gpu: "nvidia/a100/interface/sxm",
        date: "2026-12-02",
        kind: "bid",
        vendor: "nvidia",
        model: "a100",
        ram: null,
        interface: "sxm",
        ...stats({ count: 1, gpuUnits: 1, min: 0.6, p25: 0.6, median: 0.6, p75: 0.6, max: 0.6, weightedAverage: 0.6 })
      },
      {
        gpu: "nvidia/h100/ram/80Gi",
        date: "2026-12-01",
        kind: "bid",
        vendor: "nvidia",
        model: "h100",
        ram: "80Gi",
        interface: null,
        ...stats({ count: 4, gpuUnits: 5, min: 0.6, p25: 1.05, median: 1.5, p75: 2.25, max: 3.6, weightedAverage: 1.8 })
      },
      {
        gpu: "nvidia/h100/ram/80Gi",
        date: "2026-12-02",
        kind: "lease",
        vendor: "nvidia",
        model: "h100",
        ram: "80Gi",
        interface: null,
        ...stats({ count: 1, gpuUnits: 2, min: 1.8, p25: 1.8, median: 1.8, p75: 1.8, max: 1.8, weightedAverage: 1.8 })
      }
    ]);
    expect(await readFoldedDays()).toEqual([
      { date: "2026-12-01", aktPriceUsed: "1.500000000000000000" },
      { date: "2026-12-02", aktPriceUsed: "2.000000000000000000" }
    ]);
    expect(logger.info).toHaveBeenCalledWith({ event: "GPU_PRICES_FOLDED", fromDate: null, toDate: "2026-12-02", days: 2, restatedDays: 0, rows: 3 });
  });

  it("leaves out orders asking for several models, any model, a model it cannot parse or no gpu, and prices it cannot convert", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: null }],
      orders: [
        { gpus: [H100_80GI, { vendor: "nvidia", model: "a100" }], bids: [{ height: 10, price: "1000" }] },
        { gpus: [{ vendor: "nvidia", model: null }], bids: [{ height: 10, price: "1000" }] },
        { gpus: [{ vendor: "nvidia", model: "h100/ram/80Gi/extra/1" }], bids: [{ height: 10, price: "1000" }] },
        { gpus: [{ vendor: null, model: null, units: 0 }], bids: [{ height: 10, price: "1000" }] },
        { gpus: [{ ...H100_80GI, count: 0 }], bids: [{ height: 10, price: "1000" }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", denom: "uakt" }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", denom: "ufoo" }] }
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readPrices()).toEqual([]);
  });

  it("keys a bid and the lease that accepted it by the gpu the bid offered, over an order asking for any model or any memory", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        {
          gpus: [{ vendor: "nvidia", model: "a100" }],
          bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/NVIDIA/model/A100/ram/80Gi/interface/SXM"] } }],
          lease: { height: 20, price: "1000" }
        },
        {
          gpus: [{ vendor: "nvidia", model: null }],
          bids: [{ height: 10, price: "2000", offer: { attributes: ["vendor/nvidia/model/a100/ram/80Gi/interface/sxm"] } }]
        },
        {
          gpus: [{ vendor: null, model: null }],
          bids: [{ height: 10, price: "3000", offer: { attributes: ["vendor/nvidia/model/a100/ram/80Gi/interface/sxm"], version: "v1beta4" } }]
        }
      ]
    });

    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.gpu, row.kind, row.vendor, row.model, row.ram, row.interface, row.count, row.max])).toEqual([
      ["nvidia/a100/ram/80Gi/interface/sxm", "lease", "nvidia", "a100", "80Gi", "sxm", 1, 0.6],
      ["nvidia/a100/ram/80Gi/interface/sxm", "bid", "nvidia", "a100", "80Gi", "sxm", 3, 1.8]
    ]);
  });

  it("matches a v1beta4 bid whose dseq the legacy codec stored as a Long, past the low word's sign bit and past 32 bits", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        {
          dseq: "3000000000",
          gpus: [{ vendor: "nvidia", model: null }],
          bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/h100/ram/80Gi"], version: "v1beta4" } }]
        },
        {
          dseq: "4294967297",
          gpus: [{ vendor: "nvidia", model: null }],
          bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/h100/ram/80Gi"], version: "v1beta4" } }]
        }
      ]
    });

    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.gpu, row.kind, row.count])).toEqual([["nvidia/h100/ram/80Gi", "bid", 2]]);
  });

  it("falls back to the requested gpu when the bid's message offers no single parsable gpu or belongs to another bid", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100", "vendor/nvidia/model/h200"] } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100"], units: "0" } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100"], units: "0", version: "v1beta4" } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100/extra/1"] } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/h100/ram/model/a100"] } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100"], provider: "akash1elsewhere" } }] },
        { gpus: [H100_80GI], bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100"], version: "v1beta3" } }] },
        {
          gpus: [{ vendor: "nvidia", model: "a100" }],
          bids: [{ height: 10, price: "1000", offer: { attributes: ["vendor/nvidia/model/a100", "vendor/nvidia/model/h200"] } }]
        }
      ]
    });

    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.gpu, row.count])).toEqual([
      ["nvidia/a100", 1],
      ["nvidia/h100/ram/80Gi", 7]
    ]);
  });

  it("keeps the pricing bot's bids only on its tiny pricing order and none of its leases", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        { owner: PRICING_BOT, gpus: [{ ...H100_80GI, cpuUnits: 100 }], bids: [{ height: 10, price: "1000" }], lease: { height: 20, price: "1000" } },
        { owner: PRICING_BOT, gpus: [{ ...H100_80GI, cpuUnits: 4000 }], bids: [{ height: 10, price: "5000" }], lease: { height: 20, price: "5000" } },
        {
          owner: PRICING_BOT,
          gpus: [
            { ...H100_80GI, cpuUnits: 50 },
            { vendor: null, model: null, units: 0, cpuUnits: 50 }
          ],
          bids: [{ height: 10, price: "2000" }]
        },
        { gpus: [{ ...H100_80GI, cpuUnits: 4000 }], bids: [{ height: 10, price: "3000" }], lease: { height: 20, price: "3000" } }
      ]
    });

    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.kind, row.count, row.min, row.max])).toEqual([
      ["lease", 1, 1.8, 1.8],
      ["bid", 3, 0.6, 1.8]
    ]);
  });

  it("leaves out an order whose gpu vendors hide a slash that makes two different models concatenate alike", async () => {
    const { job, readPrices } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        {
          gpus: [
            { vendor: "nvidia/h100/ram", model: "a100" },
            { vendor: "nvidia", model: "h100/ram/a100" }
          ],
          bids: [{ height: 10, price: "1000" }]
        },
        { gpus: [{ vendor: "nvidia/h100/ram", model: "a100" }], bids: [{ height: 10, price: "1000" }] }
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readPrices()).toEqual([]);
  });

  it("writes the same rows when it runs again over days it already folded", async () => {
    const { job, readPrices, readFoldedDays, logger } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [{ gpus: [H100_80GI], bids: [{ height: 10, price: "1000" }], lease: { height: 20, price: "1000" } }]
    });
    await job.run(new AbortController().signal);
    const firstRun = { prices: await readPrices(), days: await readFoldedDays() };

    await job.run(new AbortController().signal);

    expect({ prices: await readPrices(), days: await readFoldedDays() }).toEqual(firstRun);
    expect(firstRun.prices).toHaveLength(2);
    expect(logger.info).toHaveBeenLastCalledWith({
      event: "GPU_PRICES_FOLDED",
      fromDate: "2026-12-01",
      toDate: "2026-12-01",
      days: 0,
      restatedDays: 0,
      rows: 0
    });
  });

  it("carries on from the last day it folded once more days close", async () => {
    const { job, closeDay, readPrices, logger } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [
        {
          gpus: [H100_80GI],
          bids: [
            { height: 10, price: "1000" },
            { height: 110, price: "2000" }
          ]
        }
      ]
    });
    await job.run(new AbortController().signal);

    await closeDay({ date: "2026-12-02", closeHeight: 200, aktPrice: "1" });
    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.date, row.max])).toEqual([
      ["2026-12-01", 0.6],
      ["2026-12-02", 1.2]
    ]);
    expect(logger.info).toHaveBeenLastCalledWith({
      event: "GPU_PRICES_FOLDED",
      fromDate: "2026-12-01",
      toDate: "2026-12-02",
      days: 1,
      restatedDays: 0,
      rows: 1
    });
  });

  it("folds a history longer than one batch in several commits", async () => {
    const days = Array.from({ length: FOLD_BATCH_DAYS + 2 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10),
      closeHeight: (index + 1) * 10,
      aktPrice: "1"
    }));
    const { job, db, readPrices, readFoldedDays, logger } = await setup({
      days,
      orders: [
        {
          gpus: [H100_80GI],
          bids: [
            { height: 5, price: "1000" },
            { height: days[days.length - 1].closeHeight, price: "1000" }
          ]
        }
      ]
    });
    const transaction = vi.spyOn(db, "transaction");

    await job.run(new AbortController().signal);
    const commits = transaction.mock.calls.length;
    transaction.mockRestore();

    expect(commits).toBe(2);
    expect((await readPrices()).map(row => row.date)).toEqual([days[0].date, days[days.length - 1].date]);
    expect(await readFoldedDays()).toHaveLength(FOLD_BATCH_DAYS + 2);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "GPU_PRICES_FOLDED", days: FOLD_BATCH_DAYS + 2, rows: 2 }));
  });

  it("folds a day again once its AKT close arrives or moves, and leaves the days whose close held alone", async () => {
    const { job, db, readPrices, readFoldedDays, logger } = await setup({
      days: [
        { date: "2026-12-01", closeHeight: 100, aktPrice: "1" },
        { date: "2026-12-02", closeHeight: 200, aktPrice: null }
      ],
      orders: [
        {
          gpus: [H100_80GI],
          bids: [
            { height: 10, price: "1000", denom: "uakt" },
            { height: 110, price: "1000", denom: "uakt" }
          ]
        }
      ]
    });
    await job.run(new AbortController().signal);
    expect((await readPrices()).map(row => row.date)).toEqual(["2026-12-01"]);

    await db.insert(DailyPrices).values({ date: "2026-12-02", denom: "uakt", price: "3" });
    await job.run(new AbortController().signal);

    expect((await readPrices()).map(row => [row.date, row.max])).toEqual([
      ["2026-12-01", 0.6],
      ["2026-12-02", 1.8]
    ]);
    expect(await readFoldedDays()).toEqual([
      { date: "2026-12-01", aktPriceUsed: "1.000000000000000000" },
      { date: "2026-12-02", aktPriceUsed: "3.000000000000000000" }
    ]);
    expect(logger.info).toHaveBeenLastCalledWith({
      event: "GPU_PRICES_FOLDED",
      fromDate: "2026-12-02",
      toDate: "2026-12-02",
      days: 0,
      restatedDays: 1,
      rows: 1
    });
  });

  it("restates each stale stretch once, in windows past the previous one", async () => {
    const days = Array.from({ length: FOLD_BATCH_DAYS + 2 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10),
      closeHeight: (index + 1) * 10,
      aktPrice: "1"
    }));
    const { job, db, logger } = await setup({ days, orders: [] });
    await job.run(new AbortController().signal);

    await db.update(DailyPrices).set({ price: "2" }).where(eq(DailyPrices.date, days[0].date));
    await db
      .update(DailyPrices)
      .set({ price: "2" })
      .where(eq(DailyPrices.date, days[days.length - 1].date));
    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ event: "GPU_PRICES_FOLDED", days: 0, restatedDays: FOLD_BATCH_DAYS + 1 }));
  });

  it("stops before the next batch once its run is aborted, keeping what it folded", async () => {
    const { job, readPrices, readFoldedDays } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [{ gpus: [H100_80GI], bids: [{ height: 10, price: "1000" }] }]
    });
    const controller = new AbortController();
    controller.abort(new Error("job timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("job timed out");

    expect(await readPrices()).toEqual([]);
    expect(await readFoldedDays()).toEqual([]);
  });

  it("folds nothing while an akash replay owns the tables", async () => {
    const { job, db, readPrices, readFoldedDays, logger } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [{ gpus: [H100_80GI], bids: [{ height: 10, price: "1000" }] }]
    });
    await db.insert(IndexerState).values({ stream: replayStream("akash"), lastHeight: 5, updatedAt: new Date() });

    await job.run(new AbortController().signal);

    expect(await readPrices()).toEqual([]);
    expect(await readFoldedDays()).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ event: "GPU_PRICES_RESET_DURING_RUN", fromDate: null, stoppedAtDate: null, rows: 0 });
  });

  it("stops a restatement without folding once an akash replay starts", async () => {
    const { job, db, readFoldedDays, logger } = await setup({ days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }], orders: [] });
    await job.run(new AbortController().signal);
    await db.update(DailyPrices).set({ price: "2" });
    await db.insert(IndexerState).values({ stream: replayStream("akash"), lastHeight: 5, updatedAt: new Date() });

    await job.run(new AbortController().signal);

    expect(await readFoldedDays()).toEqual([{ date: "2026-12-01", aktPriceUsed: "1.000000000000000000" }]);
    expect(logger.info).toHaveBeenLastCalledWith({ event: "GPU_PRICES_RESET_DURING_RUN", fromDate: "2026-12-01", stoppedAtDate: "2026-12-01", rows: 0 });
  });

  it("is emptied by an akash reset and folds the replayed history again from its first day", async () => {
    const { job, db, closeDay, readPrices, readFoldedDays } = await setup({
      days: [{ date: "2026-12-01", closeHeight: 100, aktPrice: "1" }],
      orders: [{ gpus: [H100_80GI], bids: [{ height: 10, price: "1000" }] }]
    });
    await job.run(new AbortController().signal);

    await db.transaction(tx => container.resolve(ModuleResetService).reset(tx, "akash"));
    expect({ prices: await readPrices(), days: await readFoldedDays() }).toEqual({ prices: [], days: [] });
    await db.delete(DailyPrices);
    await closeDay({ date: "2026-12-01", closeHeight: 100, aktPrice: "1" });
    await job.run(new AbortController().signal);

    expect(await readFoldedDays()).toEqual([{ date: "2026-12-01", aktPriceUsed: "1.000000000000000000" }]);
  });

  it("stops without resurrecting its days when an akash reset lands between two batches", async () => {
    const days = Array.from({ length: FOLD_BATCH_DAYS + 1 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10),
      closeHeight: (index + 1) * 10,
      aktPrice: "1"
    }));
    const { job, db, readPrices, readFoldedDays, logger } = await setup({ days, orders: [{ gpus: [H100_80GI], bids: [{ height: 5, price: "1000" }] }] });
    const transaction = db.transaction.bind(db);
    const resetAfterFirstBatch = vi.spyOn(db, "transaction").mockImplementationOnce(async (...args: Parameters<typeof db.transaction>) => {
      const result = await transaction(...args);
      await db.delete(GpuDailyPrices);
      await db.delete(GpuPriceFoldedDays);
      return result;
    });

    await job.run(new AbortController().signal);
    resetAfterFirstBatch.mockRestore();

    expect(await readPrices()).toEqual([]);
    expect(await readFoldedDays()).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ event: "GPU_PRICES_RESET_DURING_RUN", fromDate: null, stoppedAtDate: days[FOLD_BATCH_DAYS - 1].date, rows: 1 });
  });

  function stats(values: { count: number; gpuUnits: number; min: number; p25: number; median: number; p75: number; max: number; weightedAverage: number }) {
    return {
      count: values.count,
      gpuUnits: values.gpuUnits,
      min: expect.closeTo(values.min, 9),
      p25: expect.closeTo(values.p25, 9),
      median: expect.closeTo(values.median, 9),
      p75: expect.closeTo(values.p75, 9),
      max: expect.closeTo(values.max, 9),
      weightedAverage: expect.closeTo(values.weightedAverage, 9)
    };
  }

  async function setup(input: { days: { date: string; closeHeight: number; aktPrice: string | null }[]; orders: OrderInput[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(GpuDailyPrices);
    await db.delete(GpuPriceFoldedDays);
    await db.delete(IndexerState);
    await db.delete(Messages);
    await db.delete(DailyPrices);
    await db.delete(NetworkRollups);
    await db.delete(Leases);
    await db.delete(Bids);
    await db.delete(DeploymentGroupResources);
    await db.delete(DeploymentGroups);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const accounts = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }, { address: PRICING_BOT }])
      .returning();
    const accountIds = new Map(accounts.map(account => [account.address, account.id]));
    const bidMessageTypeIds = await seedBidMessageTypes(db);
    for (const [index, order] of input.orders.entries()) {
      await seedOrder(db, { accountIds, bidMessageTypeIds, messageTxIndex: index, dseq: order.dseq ?? String(index + 1), order });
    }

    const closeDay = async (day: { date: string; closeHeight: number; aktPrice: string | null }) => {
      await db.insert(NetworkRollups).values(buildRollup(day.date, day.closeHeight));
      if (day.aktPrice !== null) await db.insert(DailyPrices).values({ date: day.date, denom: "uakt", price: day.aktPrice });
    };
    for (const day of input.days) await closeDay(day);

    const logger = mock<LoggerService>();

    return {
      job: new GpuPricesJob(db, mock<EnvConfig>({ PRICING_BOT_ADDRESS: PRICING_BOT }), logger),
      db,
      logger,
      closeDay,
      readPrices: async () => await db.select().from(GpuDailyPrices).orderBy(asc(GpuDailyPrices.gpu), asc(GpuDailyPrices.date), asc(GpuDailyPrices.kind)),
      readFoldedDays: async () => await db.select().from(GpuPriceFoldedDays).orderBy(asc(GpuPriceFoldedDays.date))
    };
  }

  async function seedBidMessageTypes(db: ChainDatabase) {
    await db.delete(MessageTypes);
    const types = await db
      .insert(MessageTypes)
      .values([{ type: "/akash.market.v1beta4.MsgCreateBid" }, { type: "/akash.market.v1beta5.MsgCreateBid" }, { type: "/akash.market.v1beta3.MsgCreateBid" }])
      .returning();
    return { v1beta4: types[0].id, v1beta5: types[1].id, v1beta3: types[2].id };
  }

  async function seedOrder(
    db: ChainDatabase,
    {
      accountIds,
      bidMessageTypeIds,
      messageTxIndex,
      dseq,
      order
    }: {
      accountIds: Map<string, number>;
      bidMessageTypeIds: Record<"v1beta3" | "v1beta4" | "v1beta5", number>;
      messageTxIndex: number;
      dseq: string;
      order: OrderInput;
    }
  ) {
    const owner = order.owner ?? "akash1owner";
    const providerId = accountIds.get("akash1provider") as number;
    const [deployment] = await db
      .insert(Deployments)
      .values(buildDeployment(accountIds.get(owner) as number, dseq))
      .returning();
    const [group] = await db.insert(DeploymentGroups).values({ deploymentId: deployment.id, gseq: 1 }).returning();
    await db.insert(DeploymentGroupResources).values(
      order.gpus.map((gpu, idx) => ({
        deploymentGroupId: group.id,
        idx,
        count: gpu.count ?? 1,
        cpuUnits: gpu.cpuUnits ?? 1000,
        gpuUnits: gpu.units ?? 1,
        gpuVendor: gpu.vendor,
        gpuModel: gpu.model,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0,
        price: "0",
        priceDenom: "uact"
      }))
    );
    for (const [bseq, bid] of (order.bids ?? []).entries()) {
      await db.insert(Bids).values({
        deploymentId: deployment.id,
        gseq: 1,
        oseq: 1,
        bseq,
        providerAccountId: providerId,
        price: bid.price,
        denom: bid.denom ?? "uact",
        createdHeight: bid.height
      });
      if (bid.offer) {
        const version = bid.offer.version ?? "v1beta5";
        await db.insert(Messages).values({
          height: bid.height,
          txIndex: messageTxIndex,
          index: bseq,
          typeId: bidMessageTypeIds[version],
          body: buildBidBody({ owner, provider: bid.offer.provider ?? "akash1provider", dseq, bseq, offer: bid.offer, version })
        });
      }
    }
    if (order.lease) {
      await db.insert(Leases).values({
        deploymentId: deployment.id,
        deploymentGroupId: group.id,
        gseq: 1,
        oseq: 1,
        providerAccountId: providerId,
        price: order.lease.price,
        denom: order.lease.denom ?? "uact",
        predictedClosedHeight: "0",
        createdHeight: order.lease.height,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      });
    }
  }

  function buildBidBody({
    owner,
    provider,
    dseq,
    bseq,
    offer,
    version
  }: {
    owner: string;
    provider: string;
    dseq: string;
    bseq: number;
    offer: BidOffer;
    version: "v1beta3" | "v1beta4" | "v1beta5";
  }) {
    const units = offer.units ?? "1";
    const resourcesOffer = [
      {
        count: 1,
        resources: {
          id: 1,
          cpu: { units: { val: version === "v1beta5" ? "1000" : Buffer.from("1000").toString("base64") }, attributes: [] },
          gpu: {
            units: { val: version === "v1beta5" ? units : Buffer.from(units).toString("base64") },
            attributes: offer.attributes.map(key => ({ key, value: "true" }))
          }
        }
      }
    ];
    return version === "v1beta5"
      ? { id: { owner, dseq, gseq: 1, oseq: 1, provider, bseq }, price: { denom: "uact", amount: "0" }, resourcesOffer }
      : { order: { owner, dseq: toStoredLong(dseq), gseq: 1, oseq: 1 }, provider, price: { denom: "uact", amount: "0" }, resourcesOffer };
  }

  function toStoredLong(decimal: string) {
    const value = BigInt(decimal);
    return { low: Number(BigInt.asIntN(32, value & 0xffffffffn)), high: Number(value >> 32n), unsigned: true };
  }

  function buildDeployment(ownerAccountId: number, dseq: string) {
    return {
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 1,
      createdHeight: 1,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }

  function buildRollup(date: string, closeHeight: number) {
    return {
      date,
      closeHeight,
      closeAt: new Date(`${date}T23:59:59Z`),
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      dailyLeaseCount: 0,
      activeProviderCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "0",
      totalUusdcSpent: "0",
      totalUactSpent: "0",
      dailyUaktSpent: "0",
      dailyUusdcSpent: "0",
      dailyUactSpent: "0"
    };
  }
});
