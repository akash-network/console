import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { TransactionDetail, TransactionSummary } from "@src/http-schemas/transactions.schema";
import { TransactionQueryService } from "@src/services/transaction-query/transaction-query.service";

describe("transactionsRouter", () => {
  const hash = "AB".repeat(32);

  it("lists the latest transactions with the requested limit", async () => {
    const { app, transactionQuery } = setup();
    const transaction = buildSummary();
    transactionQuery.listLatest.mockResolvedValue([transaction]);

    const response = await app.request("/v1/transactions?limit=5");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [transaction] });
    expect(transactionQuery.listLatest).toHaveBeenCalledWith(5);
  });

  it("defaults the limit to 20 and rejects one outside 1 to 100", async () => {
    const { app, transactionQuery } = setup();
    transactionQuery.listLatest.mockResolvedValue([]);

    await app.request("/v1/transactions");

    expect(transactionQuery.listLatest).toHaveBeenCalledWith(20);
    expect((await app.request("/v1/transactions?limit=100")).status).toBe(200);
    expect((await app.request("/v1/transactions?limit=101")).status).toBe(400);
    expect((await app.request("/v1/transactions?limit=0")).status).toBe(400);
    expect((await app.request("/v1/transactions?limit=1.5")).status).toBe(400);
  });

  it("returns a transaction by hash and 404 for a hash that is not indexed", async () => {
    const { app, transactionQuery } = setup();
    const transaction: TransactionDetail = {
      ...buildSummary(),
      feePayer: null,
      feeGranter: null,
      timeoutHeight: "18446744073709551615",
      signers: [{ address: "akash1signer", sequence: "3" }],
      messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: null, data: { from_address: "akash1from" }, relatedDeployment: null }],
      events: [{ index: 0, type: "message", msgIndex: 0, attributes: [["action", "/cosmos.bank.v1beta1.MsgSend"]] }]
    };
    transactionQuery.getByHash.mockImplementation(async requested => (requested === hash ? transaction : null));

    const found = await app.request(`/v1/transactions/${hash}`);
    const missing = await app.request(`/v1/transactions/${"CD".repeat(32)}`);

    expect(await found.json()).toEqual({ data: transaction });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ code: "not_found" }));
  });

  it("accepts a lowercase hash and rejects one that is not 64 hex characters", async () => {
    const { app, transactionQuery } = setup();
    transactionQuery.getByHash.mockResolvedValue(null);

    expect((await app.request(`/v1/transactions/${hash.toLowerCase()}`)).status).toBe(404);
    expect((await app.request(`/v1/transactions/${hash}AB`)).status).toBe(400);
    expect((await app.request(`/v1/transactions/x${hash}`)).status).toBe(400);
    expect((await app.request(`/v1/transactions/${hash.slice(2)}`)).status).toBe(400);
    expect((await app.request(`/v1/transactions/${"ZZ".repeat(32)}`)).status).toBe(400);
    expect(transactionQuery.getByHash).toHaveBeenCalledTimes(1);
  });

  function setup() {
    const transactionQuery = mock<TransactionQueryService>();
    container.registerInstance(TransactionQueryService, transactionQuery);
    return { app: createApp("api"), transactionQuery };
  }

  function buildSummary(): TransactionSummary {
    return {
      height: 42,
      index: 0,
      datetime: "2026-08-11T00:00:00.000Z",
      hash,
      code: 0,
      codespace: null,
      error: null,
      gasUsed: 1,
      gasWanted: 2,
      fee: [{ denom: "uakt", amount: "5" }],
      memo: null,
      messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "25" } }]
    };
  }
});
