import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { PriceQueryService } from "@src/services/price-query/price-query.service";

describe("pricesRouter", () => {
  it("lists the uakt closes by default and passes on a denom and window", async () => {
    const { app, priceQuery } = setup();
    const prices = [{ date: "2026-12-01", price: "2.500000000000000000" }];
    priceQuery.list.mockResolvedValue(prices);

    const response = await app.request("/v1/prices");
    const windowed = await app.request("/v1/prices?denom=uusdc&from=2026-12-01&to=2026-12-01");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { denom: "uakt", prices } });
    expect(await windowed.json()).toEqual({ data: { denom: "uusdc", prices } });
    expect(priceQuery.list.mock.calls).toEqual([[{ denom: "uakt" }], [{ denom: "uusdc", from: "2026-12-01", to: "2026-12-01" }]]);
  });

  it("rejects a malformed denom, a date that is not a day and a window that ends before it starts", async () => {
    const { app, priceQuery } = setup();

    expect((await app.request("/v1/prices?denom=UAKT")).status).toBe(400);
    expect((await app.request("/v1/prices?denom=u")).status).toBe(400);
    expect((await app.request("/v1/prices?from=2026-12-01T00:00:00Z")).status).toBe(400);
    expect((await app.request("/v1/prices?to=2026-13-01")).status).toBe(400);
    expect((await app.request("/v1/prices?from=2026-12-02&to=2026-12-01")).status).toBe(400);
    expect(priceQuery.list).not.toHaveBeenCalled();
  });

  it("accepts a window open at either end", async () => {
    const { app, priceQuery } = setup();
    priceQuery.list.mockResolvedValue([]);

    expect((await app.request("/v1/prices?from=2026-12-02")).status).toBe(200);
    expect((await app.request("/v1/prices?to=2026-12-01")).status).toBe(200);
  });

  it.each([
    ["in year zero", "from=0000-01-01"],
    ["before 1970", "to=1969-12-31"],
    ["on 9999-12-31", "to=9999-12-31"]
  ])("rejects a window day %s", async (_case, query) => {
    const { app, priceQuery } = setup();

    expect((await app.request(`/v1/prices?${query}`)).status).toBe(400);
    expect(priceQuery.list).not.toHaveBeenCalled();
  });

  it("accepts a window from the first day of 1970 to the day before 9999-12-31", async () => {
    const { app, priceQuery } = setup();
    priceQuery.list.mockResolvedValue([]);

    expect((await app.request("/v1/prices?from=1970-01-01&to=9999-12-30")).status).toBe(200);
    expect(priceQuery.list).toHaveBeenCalledWith({ denom: "uakt", from: "1970-01-01", to: "9999-12-30" });
  });

  function setup() {
    const priceQuery = mock<PriceQueryService>();
    container.registerInstance(PriceQueryService, priceQuery);
    return { app: createApp("api"), priceQuery };
  }
});
