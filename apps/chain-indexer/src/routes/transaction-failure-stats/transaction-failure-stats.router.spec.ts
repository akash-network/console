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

  it.each([
    ["in year zero", "from=0000-01-01T00:00:00Z&to=0000-01-02T00:00:00Z"],
    ["whose default start would fall in year zero", "to=0001-01-03T00:00:00Z"],
    ["before 1970", "from=1969-12-31T00:00:00Z&to=1970-01-02T00:00:00Z"],
    ["whose offset pushes it past 9999-12-30", "from=9999-12-29T00:00:00Z&to=9999-12-30T23:00:00-05:00"]
  ])("rejects a window bound %s", async (_case, query) => {
    const { app, failureStats } = setup();

    expect((await app.request(`/v1/transactions/failure-stats?${query}`)).status).toBe(400);
    expect(failureStats.count).not.toHaveBeenCalled();
  });

  it("accepts a window ending at the first instant of 1970 and one ending just before 9999-12-31", async () => {
    const { app, failureStats } = setup();
    failureStats.count.mockResolvedValue([]);

    const firstInstant = await app.request("/v1/transactions/failure-stats?to=1970-01-01T00:00:00Z");
    const lastInstant = await app.request("/v1/transactions/failure-stats?to=9999-12-30T23:59:59.999Z");

    expect(firstInstant.status).toBe(200);
    expect(lastInstant.status).toBe(200);
    expect(failureStats.count.mock.calls).toEqual([
      [{ from: new Date("1969-12-25T00:00:00.000Z"), to: new Date("1970-01-01T00:00:00.000Z") }],
      [{ from: new Date("9999-12-23T23:59:59.999Z"), to: new Date("9999-12-30T23:59:59.999Z") }]
    ]);
  });

  function setup() {
    const failureStats = mock<TransactionFailureStatsService>();
    container.registerInstance(TransactionFailureStatsService, failureStats);
    return { app: createApp("api"), failureStats };
  }
});
