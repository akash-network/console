import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { AddressBalanceLedgerService } from "@src/services/address-balance-ledger/address-balance-ledger.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("addressBalanceLedgerRouter", () => {
  it("serves a page of the address's balance changes", async () => {
    const { app, ledger } = setup();
    const page = { changes: [], nextCursor: "100-3" };
    ledger.listHistory.mockResolvedValue(page);

    const response = await app.request(
      `/v1/addresses/${ADDRESS}/balance-history?denom=ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&limit=10&before=200-4`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: page });
    expect(ledger.listHistory).toHaveBeenCalledWith(ADDRESS, {
      denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1",
      from: "2026-11-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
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
    ["a limit above 200", "limit=201"],
    ["a malformed denom", "denom=u%20akt"],
    ["a window bound that is not a time", "from=yesterday"]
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

  function setup() {
    const ledger = mock<AddressBalanceLedgerService>();
    container.registerInstance(AddressBalanceLedgerService, ledger);
    return { app: createApp("api"), ledger };
  }
});
