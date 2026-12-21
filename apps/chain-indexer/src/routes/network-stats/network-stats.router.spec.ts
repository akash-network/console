import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { GetNetworkStatsResponse, IntradayNetworkPoint } from "@src/http-schemas/network-stats.schema";
import { NetworkStatsService } from "@src/services/network-stats/network-stats.service";

describe("networkStatsRouter", () => {
  it("returns the network stats with the requested number of days", async () => {
    const { app, networkStats } = setup();
    const stats = buildStats();
    networkStats.getStats.mockResolvedValue(stats);

    const response = await app.request("/v1/network-stats?days=7");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: stats });
    expect(networkStats.getStats).toHaveBeenCalledWith({ days: 7 });
  });

  it("answers 404 until the first block has been aggregated", async () => {
    const { app, networkStats } = setup();
    networkStats.getStats.mockResolvedValue(null);

    const response = await app.request("/v1/network-stats");

    expect(response.status).toBe(404);
    expect(networkStats.getStats).toHaveBeenCalledWith({ days: 30 });
  });

  it("lists the intraday points of the last 24 hours in 10-minute buckets by default", async () => {
    const { app, networkStats } = setup();
    const point: IntradayNetworkPoint = {
      time: "2026-12-21T10:00:00.000Z",
      height: 100,
      datetime: "2026-12-21T10:09:54.000Z",
      activeLeaseCount: 3,
      totalLeaseCount: 9,
      totalTransactionCount: 40,
      active: { cpuUnits: 1, gpuUnits: 0, memoryBytes: 2, ephemeralStorageBytes: 3, persistentStorageBytes: 0 },
      totalSpent: { uakt: "1", uusdc: "2", uact: "3" }
    };
    networkStats.listIntraday.mockResolvedValue([point]);

    const response = await app.request("/v1/network-stats/intraday");
    await app.request("/v1/network-stats/intraday?hours=72&bucketMinutes=9");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { points: [point] } });
    expect(networkStats.listIntraday.mock.calls).toEqual([[{ hours: 24, bucketMinutes: 10 }], [{ hours: 72, bucketMinutes: 9 }]]);
  });

  it("rejects a window or bucket out of range and more than 500 points", async () => {
    const { app, networkStats } = setup();

    expect((await app.request("/v1/network-stats/intraday?hours=73")).status).toBe(400);
    expect((await app.request("/v1/network-stats/intraday?hours=0")).status).toBe(400);
    expect((await app.request("/v1/network-stats/intraday?bucketMinutes=0")).status).toBe(400);
    expect((await app.request("/v1/network-stats/intraday?bucketMinutes=1441")).status).toBe(400);
    expect((await app.request("/v1/network-stats/intraday?hours=72&bucketMinutes=8")).status).toBe(400);
    expect(networkStats.listIntraday).not.toHaveBeenCalled();
  });

  it("counts the partial bucket the window starts in towards the 500 points", async () => {
    const { app, networkStats } = setup();
    networkStats.listIntraday.mockResolvedValue([]);

    const fourHundredEightyOne = await app.request("/v1/network-stats/intraday?hours=24&bucketMinutes=3");
    const fiveHundredOne = await app.request("/v1/network-stats/intraday?hours=25&bucketMinutes=3");

    expect(fourHundredEightyOne.status).toBe(200);
    expect(fiveHundredOne.status).toBe(400);
    expect(await fiveHundredOne.json()).toEqual(
      expect.objectContaining({ data: [expect.objectContaining({ path: ["bucketMinutes"], message: "Widen the bucket: at most 500 points are served" })] })
    );
  });

  function setup() {
    const networkStats = mock<NetworkStatsService>();
    container.registerInstance(NetworkStatsService, networkStats);
    return { app: createApp("api"), networkStats };
  }

  function buildStats(): GetNetworkStatsResponse["data"] {
    return {
      height: 1,
      datetime: "2026-08-11T00:00:00.000Z",
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      transactionCount: 0,
      activeProviderCount: 0,
      active: { cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0 },
      totalSpent: { uakt: "0", uusdc: "0", uact: "0" },
      totalUsdSpent: "0",
      daily: []
    };
  }
});
