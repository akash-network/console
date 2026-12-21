import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerAddressTransactionsService } from "@src/chain-indexer/services/address-transactions/chain-indexer-address-transactions.service";

type ListAddressTransactionsResponse = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listAddressTransactions"]>>;

describe(ChainIndexerAddressTransactionsService.name, () => {
  it("serves the legacy shape from the api role's address history", async () => {
    const { service } = setup({
      data: {
        hasMore: true,
        nextCursor: "5457200-0",
        transactions: [
          {
            height: 100,
            datetime: "2026-09-25T21:44:19.314Z",
            hash: "AB12",
            code: 0,
            error: null,
            gasUsed: 50,
            gasWanted: 70,
            fee: [{ denom: "uakt", amount: "1250" }],
            memo: "rent",
            roles: ["signer", "sender"],
            messages: [
              { index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "2500" } },
              { index: 1, type: "/akash.deployment.v1beta4.MsgCloseDeployment", amount: null }
            ]
          }
        ]
      }
    });

    const result = await service.getTransactionsByAddress("akash1a", 0, 20);

    expect(result).toEqual({
      hasMore: true,
      results: [
        {
          height: 100,
          datetime: "2026-09-25T21:44:19.314Z",
          hash: "AB12",
          isSuccess: true,
          error: null,
          gasUsed: 50,
          gasWanted: 70,
          fee: 1250,
          memo: "rent",
          isSigner: true,
          messages: [
            { id: "AB12-0", type: "/cosmos.bank.v1beta1.MsgSend", amount: 2500, isReceiver: false },
            { id: "AB12-1", type: "/akash.deployment.v1beta4.MsgCloseDeployment", amount: 0, isReceiver: false }
          ]
        }
      ]
    });
  });

  it("marks a failed transaction, a receiving address and an empty memo the way the legacy indexer did", async () => {
    const { service } = setup({
      data: {
        hasMore: false,
        nextCursor: null,
        transactions: [
          {
            height: 5,
            datetime: "d",
            hash: "CD",
            code: 11,
            error: "out of gas",
            gasUsed: 1,
            gasWanted: 2,
            fee: [],
            memo: null,
            roles: ["receiver"],
            messages: [{ index: 0, type: "/m", amount: null }]
          }
        ]
      }
    });

    const result = await service.getTransactionsByAddress("akash1a", 0, 20);

    expect(result.results[0]).toMatchObject({ isSuccess: false, error: "out of gas", memo: "", fee: 0, isSigner: false, messages: [{ isReceiver: true }] });
  });

  it("sums only the uakt part of a fee, as the legacy column held uakt", async () => {
    const { service } = setup({
      data: {
        hasMore: false,
        nextCursor: null,
        transactions: [
          {
            height: 5,
            datetime: "d",
            hash: "CD",
            code: 0,
            error: null,
            gasUsed: 1,
            gasWanted: 2,
            memo: null,
            fee: [
              { denom: "uakt", amount: "300" },
              { denom: "uusdc", amount: "999" },
              { denom: "uakt", amount: "200" }
            ],
            roles: ["signer"],
            messages: []
          }
        ]
      }
    });

    const result = await service.getTransactionsByAddress("akash1a", 0, 20);

    expect(result.results[0].fee).toBe(500);
  });

  it("passes on whether the api role has older transactions after this page", async () => {
    const { service } = setup({
      data: {
        hasMore: false,
        nextCursor: null,
        transactions: [
          { height: 5, datetime: "d", hash: "CD", code: 0, error: null, gasUsed: 1, gasWanted: 2, fee: [], memo: null, roles: ["signer"], messages: [] }
        ]
      }
    });

    const result = await service.getTransactionsByAddress("akash1a", 2, 20);

    expect(result.hasMore).toBe(false);
  });

  it("passes the page through to the api role with a request deadline", async () => {
    const { service, api } = setup({ data: { hasMore: false, nextCursor: null, transactions: [] } });

    await service.getTransactionsByAddress("akash1a", 40, 20);

    expect(api.v1.listAddressTransactions).toHaveBeenCalledWith({ address: "akash1a", skip: 40, limit: 20 }, { signal: expect.any(AbortSignal) });
  });

  it("aborts the request once the configured timeout elapses", async () => {
    const { service, api } = setup({ data: { hasMore: false, nextCursor: null, transactions: [] } }, { timeoutMs: 1 });

    await service.getTransactionsByAddress("akash1a", 0, 20);
    await new Promise(resolve => setTimeout(resolve, 20));

    const [, options] = api.v1.listAddressTransactions.mock.calls[0];
    expect(options?.signal?.aborted).toBe(true);
  });

  function setup(response: ListAddressTransactionsResponse, input: { timeoutMs?: number } = {}) {
    const api = mockDeep<ChainIndexerApiClient>();
    api.v1.listAddressTransactions.mockResolvedValue(response);
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    const service = new ChainIndexerAddressTransactionsService(api, config);
    return { service, api };
  }
});
