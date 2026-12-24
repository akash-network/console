import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, DailyPrices, NetworkBlockTotals, NetworkRollups, NetworkState } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { NetworkStatsService } from "@src/services/network-stats/network-stats.service";

describe(NetworkStatsService.name, () => {
  it("returns the current network state at its aggregation height with the most recent closed days", async () => {
    const { service } = await setup();

    const stats = await service.getStats({ days: 1 });

    expect(stats).toEqual({
      height: 20,
      datetime: "2026-08-12T00:00:06.000Z",
      activeLeaseCount: 5,
      totalLeaseCount: 40,
      transactionCount: 1234,
      activeProviderCount: 3,
      active: { cpuUnits: 1000, gpuUnits: 2, memoryBytes: 4096, ephemeralStorageBytes: 8192, persistentStorageBytes: 0 },
      totalSpent: { uakt: "123.500000000000000000", uusdc: "0.000000000000000000", uact: "7.000000000000000000" },
      totalUsdSpent: "0.000032000000000000",
      daily: [
        {
          date: "2026-08-11",
          closeHeight: 19,
          activeLeaseCount: 4,
          totalLeaseCount: 39,
          totalTransactionCount: 1200,
          dailyLeaseCount: 2,
          activeProviderCount: 3,
          active: { cpuUnits: 900, gpuUnits: 1, memoryBytes: 2048, ephemeralStorageBytes: 4096, persistentStorageBytes: 0 },
          totalSpent: { uakt: "120.000000000000000000", uusdc: "0.000000000000000000", uact: "6.000000000000000000" },
          dailySpent: { uakt: "10.000000000000000000", uusdc: "0.000000000000000000", uact: "1.000000000000000000" },
          dailyUsdSpent: "0.000030000000000000",
          totalUsdSpent: "0.000031000000000000"
        }
      ]
    });
  });

  it("accumulates every closed day's USD spend, counting only the stablecoin spend of a day without an AKT price", async () => {
    const { service } = await setup();

    const stats = await service.getStats({ days: 2 });

    expect(stats?.daily.map(day => [day.date, day.totalUsdSpent])).toEqual([
      ["2026-08-10", "0.000001000000000000"],
      ["2026-08-11", "0.000031000000000000"]
    ]);
  });

  it("prices the open day's spend at that day's AKT close on top of the closed days' USD spend", async () => {
    const { service } = await setup({ openDayAktPrice: "2" });

    const stats = await service.getStats({ days: 0 });

    expect(stats?.totalUsdSpent).toBe("0.000039000000000000");
  });

  it("counts only the open day's stablecoin spend while that day has no AKT price", async () => {
    const { service } = await setup();

    const stats = await service.getStats({ days: 0 });

    expect(stats?.totalUsdSpent).toBe("0.000032000000000000");
  });

  it("omits the daily series when zero days are requested", async () => {
    const { service } = await setup();

    expect((await service.getStats({ days: 0 }))?.daily).toEqual([]);
  });

  it("returns null before the first block has been aggregated", async () => {
    const { service, db } = await setup();
    await db.delete(NetworkState);

    expect(await service.getStats({ days: 30 })).toBeNull();
  });

  it("keeps the last block of each bucket within the hours before the newest block, oldest first", async () => {
    const { service, db } = await setup();
    const times = ["08:30:59", "08:31:00", "10:00:00", "10:04:00", "10:09:00", "10:12:00", "10:31:00"];
    await db.insert(NetworkBlockTotals).values(times.map((time, index) => buildBlockTotals(100 + index, `2026-08-12T${time}Z`)));

    const tenMinutePoints = await service.listIntraday({ hours: 2, bucketMinutes: 10 });
    const hourlyPoints = await service.listIntraday({ hours: 2, bucketMinutes: 60 });
    const dailyPoints = await service.listIntraday({ hours: 2, bucketMinutes: 1440 });

    expect(tenMinutePoints.map(point => [point.time, point.height])).toEqual([
      ["2026-08-12T08:30:00.000Z", 101],
      ["2026-08-12T10:00:00.000Z", 104],
      ["2026-08-12T10:10:00.000Z", 105],
      ["2026-08-12T10:30:00.000Z", 106]
    ]);
    expect(hourlyPoints.map(point => [point.time, point.height])).toEqual([
      ["2026-08-12T08:00:00.000Z", 101],
      ["2026-08-12T10:00:00.000Z", 106]
    ]);
    expect(dailyPoints.map(point => [point.time, point.height])).toEqual([["2026-08-12T00:00:00.000Z", 106]]);
    expect(hourlyPoints[1]).toEqual({
      time: "2026-08-12T10:00:00.000Z",
      height: 106,
      datetime: "2026-08-12T10:31:00.000Z",
      activeLeaseCount: 6,
      totalLeaseCount: 60,
      totalTransactionCount: 600,
      active: { cpuUnits: 1, gpuUnits: 2, memoryBytes: 3, ephemeralStorageBytes: 4, persistentStorageBytes: 5 },
      totalSpent: { uakt: "106.000000000000000000", uusdc: "1.000000000000000000", uact: "2.000000000000000000" }
    });
  });

  it("lists no intraday points before any block totals are kept", async () => {
    const { service } = await setup();

    expect(await service.listIntraday({ hours: 24, bucketMinutes: 10 })).toEqual([]);
  });

  async function setup(input: { openDayAktPrice?: string } = {}) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkBlockTotals);
    await db.delete(DailyPrices);
    await db.delete(NetworkRollups);
    await db.delete(NetworkState);
    await db.delete(Blocks);

    await db
      .insert(Blocks)
      .values({ height: 20, datetime: new Date("2026-08-12T00:00:06Z"), hash: Buffer.from("aa20", "hex"), parentHash: null, proposerAddress: "P", txCount: 0 });
    await db.insert(NetworkState).values({
      id: 1,
      lastAggregatedHeight: 20,
      lastAggregatedAt: new Date("2026-08-12T00:00:06Z"),
      activeLeaseCount: 5,
      totalLeaseCount: 40,
      totalTxCount: 1234,
      activeProviderCount: 3,
      activeCpuUnits: 1000,
      activeGpuUnits: 2,
      activeMemoryBytes: 4096,
      activeEphemeralStorageBytes: 8192,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "123.5",
      totalUusdcSpent: "0",
      totalUactSpent: "7"
    });
    await db
      .insert(NetworkRollups)
      .values([
        buildDay("2026-08-10", 9, { totalUaktSpent: "110", dailyUaktSpent: "110" }),
        buildDay("2026-08-11", 19, { totalUaktSpent: "120", dailyUaktSpent: "10", dailyUsdSpent: "0.00003" })
      ]);

    if (input.openDayAktPrice) {
      await db.insert(DailyPrices).values({ date: "2026-08-12", denom: "uakt", price: input.openDayAktPrice });
    }

    const service = container.resolve(NetworkStatsService);
    return { service, db };
  }

  function buildBlockTotals(height: number, datetime: string): typeof NetworkBlockTotals.$inferInsert {
    const index = height - 100;
    return {
      height,
      datetime: new Date(datetime),
      activeLeaseCount: index,
      totalLeaseCount: index * 10,
      totalTxCount: index * 100,
      activeCpuUnits: 1,
      activeGpuUnits: 2,
      activeMemoryBytes: 3,
      activeEphemeralStorageBytes: 4,
      activePersistentStorageBytes: 5,
      totalUaktSpent: String(height),
      totalUusdcSpent: "1",
      totalUactSpent: "2"
    };
  }

  function buildDay(date: string, closeHeight: number, overrides: Partial<typeof NetworkRollups.$inferInsert>): typeof NetworkRollups.$inferInsert {
    return {
      date,
      closeHeight,
      closeAt: new Date(`${date}T23:59:59Z`),
      activeLeaseCount: 4,
      totalLeaseCount: 39,
      totalTxCount: 1200,
      dailyLeaseCount: 2,
      activeProviderCount: 3,
      activeCpuUnits: 900,
      activeGpuUnits: 1,
      activeMemoryBytes: 2048,
      activeEphemeralStorageBytes: 4096,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "120",
      totalUusdcSpent: "0",
      totalUactSpent: "6",
      dailyUaktSpent: "10",
      dailyUusdcSpent: "0",
      dailyUactSpent: "1",
      dailyUsdSpent: null,
      aktPriceUsed: null,
      usdComputedAt: null,
      ...overrides
    };
  }
});
