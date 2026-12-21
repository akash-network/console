import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { TransactionFailureStatsService } from "@src/services/transaction-failure-stats/transaction-failure-stats.service";

describe("transactionFailureStatsRouter", () => {
  it("counts the failures of the 7 days before now by default, with their total", async () => {
    const { app, failureStats } = setup();
    vi.useFakeTimers({ now: new Date("2026-12-21T12:00:00.000Z"), toFake: ["Date"] });
    failureStats.count.mockResolvedValue([
      { codespace: "sdk", code: 11, messageType: "/akash.market.v1beta5.MsgCreateBid", count: 3 },
      { codespace: "deployment", code: 7, messageType: null, count: 2 }
    ]);

    const response = await app.request("/v1/transactions/failure-stats");
    vi.useRealTimers();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        from: "2026-12-14T12:00:00.000Z",
        to: "2026-12-21T12:00:00.000Z",
        total: 5,
        failures: [
          { codespace: "sdk", code: 11, messageType: "/akash.market.v1beta5.MsgCreateBid", count: 3 },
          { codespace: "deployment", code: 7, messageType: null, count: 2 }
        ]
      }
    });
    expect(failureStats.count).toHaveBeenCalledWith({ from: new Date("2026-12-14T12:00:00.000Z"), to: new Date("2026-12-21T12:00:00.000Z") });
  });

  it("passes a given window on and answers a total of zero without failures", async () => {
    const { app, failureStats } = setup();
    failureStats.count.mockResolvedValue([]);

    const response = await app.request("/v1/transactions/failure-stats?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z");

    expect(await response.json()).toEqual({ data: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z", total: 0, failures: [] } });
  });

  it("rejects a malformed time, a reversed window and one longer than 31 days", async () => {
    const { app, failureStats } = setup();

    expect((await app.request("/v1/transactions/failure-stats?from=yesterday")).status).toBe(400);
    expect((await app.request("/v1/transactions/failure-stats?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z")).status).toBe(400);
    const tooLong = await app.request("/v1/transactions/failure-stats?from=2026-10-01T00:00:00Z&to=2026-12-01T00:00:00Z");
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual(expect.objectContaining({ message: "The window spans at most 31 days" }));
    expect(failureStats.count).not.toHaveBeenCalled();
  });

  function setup() {
    const failureStats = mock<TransactionFailureStatsService>();
    container.registerInstance(TransactionFailureStatsService, failureStats);
    return { app: createApp("api"), failureStats };
  }
});
