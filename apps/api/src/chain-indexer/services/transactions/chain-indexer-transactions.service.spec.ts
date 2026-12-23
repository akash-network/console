import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerTransactionsService } from "./chain-indexer-transactions.service";

type ListedTransaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listTransactions"]>>["data"][number];
type Transaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getTransaction"]>>["data"];

const HASH = "A91A0B6726FAF992ADA1C1C78CC49E0DB1449CB71CEFE467592B846D5692A8AC";

describe(ChainIndexerTransactionsService.name, () => {
  describe("getTransactions", () => {
    it("serves the legacy transaction list shape", async () => {
      const { service, api } = setup({
        transactions: [
          buildListedTransaction({
            memo: "rent",
            fee: [
              { denom: "uakt", amount: "1250" },
              { denom: "uusdc", amount: "9" }
            ],
            messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "2500" } }]
          })
        ]
      });

      const transactions = await service.getTransactions(5);

      expect(transactions).toEqual([
        {
          height: 100,
          datetime: "2026-09-25T21:44:19.314Z",
          hash: HASH,
          isSuccess: true,
          error: null,
          gasUsed: 50,
          gasWanted: 70,
          fee: 1250,
          memo: "rent",
          messages: [{ id: `${HASH}-0`, type: "/cosmos.bank.v1beta1.MsgSend", amount: 2500 }]
        }
      ]);
      expect(api.v1.listTransactions).toHaveBeenCalledWith({ limit: 5 }, { signal: expect.any(AbortSignal) });
    });

    it("reports a failed transaction's log and an empty memo as the legacy list did", async () => {
      const { service } = setup({ transactions: [buildListedTransaction({ code: 11, error: "out of gas", memo: null })] });

      const [transaction] = await service.getTransactions(1);

      expect(transaction).toMatchObject({ isSuccess: false, error: "out of gas", memo: "" });
    });
  });

  describe("getTransactionByHash", () => {
    it("serves the legacy transaction page shape", async () => {
      const { service, api } = setup({
        transaction: buildTransaction({
          memo: "hello",
          signers: [{ address: "akash1signer", sequence: "7" }],
          messages: [
            {
              index: 0,
              type: "/akash.deployment.v1beta4.MsgCloseDeployment",
              amount: null,
              data: { id: { owner: "akash1owner", dseq: "42" } },
              relatedDeployment: { owner: "akash1owner", dseq: "42" }
            },
            { index: 1, type: "/akash.hold.v1.MsgFreeze", amount: null, data: null, relatedDeployment: null }
          ]
        })
      });

      const transaction = await service.getTransactionByHash(HASH);

      expect(transaction).toEqual({
        height: 100,
        datetime: "2026-09-25T21:44:19.314Z",
        hash: HASH,
        isSuccess: true,
        multisigThreshold: undefined,
        signers: ["akash1signer"],
        error: null,
        gasUsed: 50,
        gasWanted: 70,
        fee: 1250,
        memo: "hello",
        messages: [
          {
            id: `${HASH}-0`,
            type: "/akash.deployment.v1beta4.MsgCloseDeployment",
            data: { id: { owner: "akash1owner", dseq: "42" } },
            relatedDeploymentId: "akash1owner/42"
          },
          { id: `${HASH}-1`, type: "/akash.hold.v1.MsgFreeze", data: {}, relatedDeploymentId: null }
        ]
      });
      expect(api.v1.getTransaction).toHaveBeenCalledWith({ hash: HASH }, { signal: expect.any(AbortSignal) });
    });

    it("lists a multisig's member accounts as the signers and reports its threshold", async () => {
      const { service } = setup({
        transaction: buildTransaction({
          signers: [
            { address: "akash1multisig", sequence: "3", multisig: { threshold: 2, members: ["akash1a", "akash1b", "akash1c"] } },
            { address: null, sequence: "0" }
          ]
        })
      });

      const transaction = await service.getTransactionByHash(HASH);

      expect(transaction).toMatchObject({ multisigThreshold: 2, signers: ["akash1a", "akash1b", "akash1c"] });
    });

    it("reports a failed transaction's log", async () => {
      const { service } = setup({ transaction: buildTransaction({ code: 5, error: "insufficient funds", memo: null }) });

      expect(await service.getTransactionByHash(HASH)).toMatchObject({ isSuccess: false, error: "insufficient funds", memo: "" });
    });

    it("returns null for a hash chain-indexer has not indexed", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/transactions/{hash} → 404") });

      expect(await service.getTransactionByHash(HASH)).toBeNull();
    });

    it("returns null without asking chain-indexer for a value that is not a transaction hash", async () => {
      const { service, api } = setup({});

      expect(await service.getTransactionByHash("not-a-hash")).toBeNull();
      expect(await service.getTransactionByHash(`${HASH}00`)).toBeNull();
      expect(api.v1.getTransaction).not.toHaveBeenCalled();
    });

    it("passes on any other failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/transactions/{hash} → 500");
      const { service } = setup({ failure });

      await expect(service.getTransactionByHash(HASH)).rejects.toBe(failure);
    });
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ transactions: [], timeoutMs: 1 });

    await service.getTransactions(5);
    await new Promise(resolve => setTimeout(resolve, 20));

    const [, options] = api.v1.listTransactions.mock.calls[0];
    expect(options?.signal?.aborted).toBe(true);
  });

  function buildListedTransaction(overrides: Partial<ListedTransaction>): ListedTransaction {
    return {
      index: 0,
      hash: HASH,
      code: 0,
      error: null,
      gasUsed: 50,
      gasWanted: 70,
      fee: [{ denom: "uakt", amount: "1250" }],
      memo: null,
      messages: [],
      height: 100,
      datetime: "2026-09-25T21:44:19.314Z",
      codespace: null,
      ...overrides
    };
  }

  function buildTransaction(overrides: Partial<Transaction>): Transaction {
    return {
      ...buildListedTransaction({}),
      feePayer: null,
      feeGranter: null,
      signers: [],
      messages: [],
      timeoutHeight: null,
      events: [],
      ...overrides
    };
  }

  function setup(input: { transactions?: ListedTransaction[]; transaction?: Transaction; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    api.v1.listTransactions.mockResolvedValue({ data: input.transactions ?? [], nextCursor: null });
    if (input.failure) {
      api.v1.getTransaction.mockRejectedValue(input.failure);
    } else if (input.transaction) {
      api.v1.getTransaction.mockResolvedValue({ data: input.transaction });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerTransactionsService(api, config), api };
  }
});
