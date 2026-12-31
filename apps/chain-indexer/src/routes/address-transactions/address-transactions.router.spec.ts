import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { AddressTransactionsService } from "@src/services/address-transactions/address-transactions.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("addressTransactionsRouter", () => {
  it("returns the address's page of transactions", async () => {
    const { app, addressTransactions } = setup();
    const page = { hasMore: true, nextCursor: "100-0", transactions: [] };
    addressTransactions.list.mockResolvedValue(page);

    const response = await app.request(`/v1/addresses/${ADDRESS}/transactions?skip=10&limit=5`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: page });
    expect(addressTransactions.list).toHaveBeenCalledWith(ADDRESS, { skip: 10, limit: 5 });
  });

  it("defaults to the first 20 transactions", async () => {
    const { app, addressTransactions } = setup();
    addressTransactions.list.mockResolvedValue({ hasMore: false, nextCursor: null, transactions: [] });

    await app.request(`/v1/addresses/${ADDRESS}/transactions`);

    expect(addressTransactions.list).toHaveBeenCalledWith(ADDRESS, { skip: 0, limit: 20 });
  });

  it("passes the cursor of the previous page on", async () => {
    const { app, addressTransactions } = setup();
    addressTransactions.list.mockResolvedValue({ hasMore: false, nextCursor: null, transactions: [] });

    const response = await app.request(`/v1/addresses/${ADDRESS}/transactions?before=1234567-3&limit=5`);

    expect(response.status).toBe(200);
    expect(addressTransactions.list).toHaveBeenCalledWith(ADDRESS, { skip: 0, limit: 5, before: "1234567-3" });
  });

  it("accepts a skip of up to 10,000 and rejects a deeper one", async () => {
    const { app, addressTransactions } = setup();
    addressTransactions.list.mockResolvedValue({ hasMore: false, nextCursor: null, transactions: [] });

    expect((await app.request(`/v1/addresses/${ADDRESS}/transactions?skip=10000`)).status).toBe(200);
    expect((await app.request(`/v1/addresses/${ADDRESS}/transactions?skip=10001`)).status).toBe(400);
    expect(addressTransactions.list).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed cursor", async () => {
    const { app, addressTransactions } = setup();

    expect((await app.request(`/v1/addresses/${ADDRESS}/transactions?before=1234567`)).status).toBe(400);
    expect((await app.request(`/v1/addresses/${ADDRESS}/transactions?before=12a-0`)).status).toBe(400);
    expect((await app.request(`/v1/addresses/${ADDRESS}/transactions?before=1234567-0-1`)).status).toBe(400);
    expect(addressTransactions.list).not.toHaveBeenCalled();
  });

  it("rejects an address that is not an akash account address", async () => {
    const { app, addressTransactions } = setup();

    const response = await app.request("/v1/addresses/cosmos1abc/transactions");

    expect(response.status).toBe(400);
    expect(addressTransactions.list).not.toHaveBeenCalled();
  });

  it("serves the block of the address's first transaction", async () => {
    const { app, addressTransactions } = setup();
    addressTransactions.findFirstHeight.mockResolvedValue(1234);

    const response = await app.request(`/v1/addresses/${ADDRESS}/first-transaction`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { height: 1234 } });
    expect(addressTransactions.findFirstHeight).toHaveBeenCalledWith(ADDRESS);
  });

  it("answers 404 for the first transaction of an address that has none", async () => {
    const { app, addressTransactions } = setup();
    addressTransactions.findFirstHeight.mockResolvedValue(null);

    const response = await app.request(`/v1/addresses/${ADDRESS}/first-transaction`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ code: "not_found", message: "Address has no transaction" }));
  });

  it("rejects a first transaction lookup for an address that is not an akash account address", async () => {
    const { app, addressTransactions } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/first-transaction")).status).toBe(400);
    expect(addressTransactions.findFirstHeight).not.toHaveBeenCalled();
  });

  function setup() {
    const addressTransactions = mock<AddressTransactionsService>();
    container.registerInstance(AddressTransactionsService, addressTransactions);
    return { app: createApp("api"), addressTransactions };
  }
});
