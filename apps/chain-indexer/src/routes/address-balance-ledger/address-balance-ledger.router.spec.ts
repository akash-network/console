import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { AddressBalanceDaysService } from "@src/services/address-balance-days/address-balance-days.service";
import { AddressBalanceLedgerService } from "@src/services/address-balance-ledger/address-balance-ledger.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";
const NOW = new Date("2026-12-21T12:00:00.000Z");

describe("addressBalanceLedgerRouter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves a page of the address's balance changes", async () => {
    const { app, ledger } = setup();
    const page = { changes: [], nextCursor: "100-3" };
    ledger.listHistory.mockResolvedValue(page);

    const response = await app.request(
      `/v1/addresses/${ADDRESS}/balance-history?denom=ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&reason=transfer&direction=out&limit=10&before=200-4`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: page });
    expect(ledger.listHistory).toHaveBeenCalledWith(ADDRESS, {
      denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1",
      from: "2026-11-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
      reason: "transfer",
      direction: "out",
      limit: 10,
      before: "200-4"
    });
  });

  it("defaults to the latest 50 changes of every denom", async () => {
    const { app, ledger } = setup();
    ledger.listHistory.mockResolvedValue({ changes: [], nextCursor: null });

    await app.request(`/v1/addresses/${ADDRESS}/balance-history`);

    expect(ledger.listHistory).toHaveBeenCalledWith(ADDRESS, { limit: 50 });
  });

  it.each([
    ["a malformed cursor", "before=1234567"],
    ["a limit above 1000", "limit=1001"],
    ["a reason the ledger does not know", "reason=gift"],
    ["a direction other than in or out", "direction=sideways"],
    ["a malformed denom", "denom=u%20akt"],
    ["a window bound that is not a time", "from=yesterday"],
    ["a window start in year zero", "from=0000-01-01T00:00:00Z"],
    ["a window end before 1970", "to=1969-12-31T23:59:59Z"],
    ["a window end whose offset pushes it past 9999-12-30", "to=9999-12-30T23:00:00-05:00"]
  ])("rejects %s", async (_case, query) => {
    const { app, ledger } = setup();

    expect((await app.request(`/v1/addresses/${ADDRESS}/balance-history?${query}`)).status).toBe(400);
    expect(ledger.listHistory).not.toHaveBeenCalled();
  });

  it("rejects an address that is not an akash account address", async () => {
    const { app, ledger } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/balance-history")).status).toBe(400);
    expect(ledger.listHistory).not.toHaveBeenCalled();
  });

  describe("GET /v1/addresses/{address}/balance-summary", () => {
    it("totals the window it is given", async () => {
      const { app, ledger } = setup();
      const summary = { from: "2026-01-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z", totals: [] };
      ledger.summarize.mockResolvedValue(summary);

      const response = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: summary });
      expect(ledger.summarize).toHaveBeenCalledWith(ADDRESS, { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2027-01-01T00:00:00Z") });
    });

    it("defaults to the 30 days before now", async () => {
      const { app, ledger } = setup();
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      ledger.summarize.mockResolvedValue({ from: "", to: "", totals: [] });

      await app.request(`/v1/addresses/${ADDRESS}/balance-summary`);

      expect(ledger.summarize).toHaveBeenCalledWith(ADDRESS, { from: new Date("2026-11-21T12:00:00.000Z"), to: NOW });
    });

    it("counts the default 30 days back from the end it is given", async () => {
      const { app, ledger } = setup();
      ledger.summarize.mockResolvedValue({ from: "", to: "", totals: [] });

      await app.request(`/v1/addresses/${ADDRESS}/balance-summary?to=2026-03-31T00:00:00Z`);

      expect(ledger.summarize).toHaveBeenCalledWith(ADDRESS, { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-03-31T00:00:00Z") });
    });

    it("runs a window from the start it is given up to now", async () => {
      const { app, ledger } = setup();
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      ledger.summarize.mockResolvedValue({ from: "", to: "", totals: [] });

      await app.request(`/v1/addresses/${ADDRESS}/balance-summary?from=2026-12-01T00:00:00Z`);

      expect(ledger.summarize).toHaveBeenCalledWith(ADDRESS, { from: new Date("2026-12-01T00:00:00Z"), to: NOW });
    });

    it("accepts a window of exactly 366 days and rejects a longer one", async () => {
      const { app, ledger } = setup();
      ledger.summarize.mockResolvedValue({ from: "", to: "", totals: [] });

      const longest = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?from=2026-01-01T00:00:00Z&to=2027-01-02T00:00:00Z`);
      const tooLong = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?from=2026-01-01T00:00:00Z&to=2027-01-02T00:00:00.001Z`);

      expect(longest.status).toBe(200);
      expect(tooLong.status).toBe(400);
      expect(await tooLong.json()).toEqual(expect.objectContaining({ message: "The window spans at most 366 days" }));
      expect(ledger.summarize).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["in year zero", "from=0000-01-01T00:00:00Z&to=0000-01-02T00:00:00Z"],
      ["before 1970", "from=1969-12-31T00:00:00Z&to=1970-01-02T00:00:00Z"],
      ["whose offset pushes it past 9999-12-30", "from=9999-12-29T00:00:00Z&to=9999-12-30T23:00:00-05:00"]
    ])("rejects a window bound %s", async (_case, query) => {
      const { app, ledger } = setup();

      expect((await app.request(`/v1/addresses/${ADDRESS}/balance-summary?${query}`)).status).toBe(400);
      expect(ledger.summarize).not.toHaveBeenCalled();
    });

    it("accepts a window from the first instant of 1970 and one ending just before 9999-12-31", async () => {
      const { app, ledger } = setup();
      ledger.summarize.mockResolvedValue({ from: "", to: "", totals: [] });

      const firstInstant = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?from=1970-01-01T00:00:00Z&to=1970-01-02T00:00:00Z`);
      const lastInstant = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?to=9999-12-30T23:59:59.999Z`);

      expect(firstInstant.status).toBe(200);
      expect(lastInstant.status).toBe(200);
      expect(ledger.summarize).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["ends before it starts", "from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z"],
      ["is empty", "from=2026-12-01T00:00:00Z&to=2026-12-01T00:00:00Z"]
    ])("rejects a window that %s", async (_case, query) => {
      const { app, ledger } = setup();

      const response = await app.request(`/v1/addresses/${ADDRESS}/balance-summary?${query}`);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(expect.objectContaining({ message: "The window must start before it ends" }));
      expect(ledger.summarize).not.toHaveBeenCalled();
    });

    it("rejects an address that is not an akash account address", async () => {
      const { app, ledger } = setup();

      expect((await app.request("/v1/addresses/cosmos1abc/balance-summary")).status).toBe(400);
      expect(ledger.summarize).not.toHaveBeenCalled();
    });
  });

  describe("balance days", () => {
    it("serves the balance of the token and period it is asked for", async () => {
      const { app, balanceDays } = setup();
      const data = { denom: "uact", points: [{ day: "2026-12-22", balance: "5" }] };
      balanceDays.list.mockResolvedValue(data);

      const response = await app.request(`/v1/addresses/${ADDRESS}/balance-days?denom=uact&days=30`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data });
      expect(balanceDays.list).toHaveBeenCalledWith(ADDRESS, { denom: "uact", days: 30 });
    });

    it("defaults to a year of AKT", async () => {
      const { app, balanceDays } = setup();
      balanceDays.list.mockResolvedValue({ denom: "uakt", points: [] });

      await app.request(`/v1/addresses/${ADDRESS}/balance-days`);

      expect(balanceDays.list).toHaveBeenCalledWith(ADDRESS, { denom: "uakt", days: 365 });
    });

    it.each(["days=0", "days=10001", "denom=u%20akt"])("rejects %s", async query => {
      const { app, balanceDays } = setup();

      expect((await app.request(`/v1/addresses/${ADDRESS}/balance-days?${query}`)).status).toBe(400);
      expect(balanceDays.list).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const ledger = mock<AddressBalanceLedgerService>();
    container.registerInstance(AddressBalanceLedgerService, ledger);
    const balanceDays = mock<AddressBalanceDaysService>();
    container.registerInstance(AddressBalanceDaysService, balanceDays);
    return { app: createApp("api"), ledger, balanceDays };
  }
});
