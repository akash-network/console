import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerDeploymentDepositsService } from "./chain-indexer-deployment-deposits.service";

type DepositsPage = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listDeploymentDeposits"]>>["data"];
type Deposit = DepositsPage["deposits"][number];
type Transaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getTransaction"]>>["data"];

const OWNER = "akash1owner";
const HASH = "AB".repeat(32);
const SINCE = new Date("2026-12-01T00:00:00.000Z");
const UNTIL = new Date("2026-12-01T00:10:00.000Z");

describe(ChainIndexerDeploymentDepositsService.name, () => {
  describe("findTopUpTxHashes", () => {
    it("returns the hashes of the top-ups of exactly that amount, oldest first", async () => {
      const { service } = setup({
        pages: [
          {
            deposits: [
              buildDeposit({ kind: "deployment_create", txHash: "CREATE", amount: "500000" }),
              buildDeposit({ txHash: "FIRST", amount: "500000" }),
              buildDeposit({ txHash: "OTHER-AMOUNT", amount: "5000000" }),
              buildDeposit({ txHash: null, amount: "500000" }),
              buildDeposit({ txHash: "SECOND", amount: "500000" })
            ],
            nextCursor: null
          }
        ]
      });

      const hashes = await service.findTopUpTxHashes({ owner: OWNER, dseq: "42", amount: "500000", since: SINCE, until: UNTIL });

      expect(hashes).toEqual(["FIRST", "SECOND"]);
    });

    it("asks for that deployment in a window that still holds the block at its end", async () => {
      const { service, api } = setup({ pages: [{ deposits: [], nextCursor: null }] });

      await service.findTopUpTxHashes({ owner: OWNER, dseq: "42", amount: "500000", since: SINCE, until: UNTIL });

      expect(api.v1.listDeploymentDeposits).toHaveBeenCalledWith(
        { owners: OWNER, dseq: "42", from: "2026-12-01T00:00:00.000Z", to: "2026-12-01T00:10:00.001Z", limit: 1000, after: undefined },
        { signal: expect.any(AbortSignal) }
      );
    });

    it("reads every page", async () => {
      const { service, api } = setup({
        pages: [
          { deposits: [buildDeposit({ txHash: "FIRST" })], nextCursor: "10-0-1" },
          { deposits: [buildDeposit({ txHash: "SECOND" })], nextCursor: "11-0-1" },
          { deposits: [buildDeposit({ txHash: "THIRD" })], nextCursor: null }
        ]
      });

      const hashes = await service.findTopUpTxHashes({ owner: OWNER, dseq: "42", amount: "500000", since: SINCE, until: UNTIL });

      expect(hashes).toEqual(["FIRST", "SECOND", "THIRD"]);
      expect(api.v1.listDeploymentDeposits.mock.calls.map(([query]) => query.after)).toEqual([undefined, "10-0-1", "11-0-1"]);
    });
  });

  describe("findTxResult", () => {
    it("tells a transaction that succeeded from one that failed", async () => {
      const { service, api } = setup({ transactionCode: 0 });
      expect(await service.findTxResult(HASH)).toEqual({ isSucceeded: true });
      expect(api.v1.getTransaction).toHaveBeenCalledWith({ hash: HASH }, { signal: expect.any(AbortSignal) });

      const failed = setup({ transactionCode: 11 });
      expect(await failed.service.findTxResult(HASH)).toEqual({ isSucceeded: false });
    });

    it("returns nothing for a transaction chain-indexer has not indexed", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/transactions/{hash} → 404") });

      expect(await service.findTxResult(HASH)).toBeUndefined();
    });

    it("returns nothing for anything that is not a transaction hash, without asking", async () => {
      const { service, api } = setup({ transactionCode: 0 });

      expect(await service.findTxResult("not-a-hash")).toBeUndefined();
      expect(await service.findTxResult(`${HASH}AB`)).toBeUndefined();
      expect(await service.findTxResult(`x${HASH}`)).toBeUndefined();
      expect(api.v1.getTransaction).not.toHaveBeenCalled();
    });

    it("passes on any other failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/transactions/{hash} → 500");
      const { service } = setup({ failure });
      await expect(service.findTxResult(HASH)).rejects.toBe(failure);

      const notAResponse = Object.assign(new Error("socket hang up"), { status: 404 });
      const hungUp = setup({ failure: notAResponse });
      await expect(hungUp.service.findTxResult(HASH)).rejects.toBe(notAResponse);
    });
  });

  describe("findTip", () => {
    it("returns the block time chain-indexer's deposits reach", async () => {
      const { service, api } = setup({ tipDatetime: "2026-12-01T00:09:54.000Z" });

      expect(await service.findTip()).toEqual({ time: new Date("2026-12-01T00:09:54.000Z"), isRebuilding: false });
      expect(api.v1.getDeploymentDepositsTip).toHaveBeenCalledWith({}, { signal: expect.any(AbortSignal) });
    });

    it("tells when chain-indexer is rebuilding its deposits", async () => {
      const { service } = setup({ tipDatetime: "2026-12-01T00:09:54.000Z", isRebuilding: true });

      expect(await service.findTip()).toEqual({ time: new Date("2026-12-01T00:09:54.000Z"), isRebuilding: true });
    });

    it("returns nothing while chain-indexer has no block", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/deployment-deposits/tip → 404") });

      expect(await service.findTip()).toBeUndefined();
    });

    it("passes on any other failure", async () => {
      const failure = new ApiError(503, {}, "GET /v1/deployment-deposits/tip → 503");
      const { service } = setup({ failure });
      await expect(service.findTip()).rejects.toBe(failure);

      const notAResponse = Object.assign(new Error("socket hang up"), { status: 404 });
      const hungUp = setup({ failure: notAResponse });
      await expect(hungUp.service.findTip()).rejects.toBe(notAResponse);
    });
  });

  describe("findDeposits", () => {
    it("sums the deposits per deployment, kind and top-up transaction, a create carrying no hash", async () => {
      const { service, api } = setup({
        pages: [
          {
            deposits: [
              buildDeposit({ dseq: "1", kind: "deployment_create", txHash: "CREATE", microUsd: 2_500_000 }),
              buildDeposit({ dseq: "1", txHash: "TOP-UP", microUsd: 100.5 }),
              buildDeposit({ dseq: "1", txHash: "TOP-UP", microUsd: 200.25 }),
              buildDeposit({ dseq: "1", txHash: "LATER", microUsd: 7 }),
              buildDeposit({ dseq: "2", txHash: "TOP-UP", microUsd: 9 }),
              buildDeposit({ owner: "akash1other", dseq: "1", txHash: "TOP-UP", microUsd: 11 })
            ],
            nextCursor: null
          }
        ]
      });
      const from = new Date("2026-12-01T00:00:00.000Z");
      const to = new Date("2026-12-02T00:00:00.000Z");

      const deposits = await service.findDeposits({ owners: [OWNER, "akash1other"], from, to });

      expect(deposits).toEqual([
        { owner: OWNER, dseq: "1", kind: "deployment_create", txHash: null, depositedMicroUsd: "2500000" },
        { owner: OWNER, dseq: "1", kind: "top_up", txHash: "TOP-UP", depositedMicroUsd: "300.75" },
        { owner: OWNER, dseq: "1", kind: "top_up", txHash: "LATER", depositedMicroUsd: "7" },
        { owner: OWNER, dseq: "2", kind: "top_up", txHash: "TOP-UP", depositedMicroUsd: "9" },
        { owner: "akash1other", dseq: "1", kind: "top_up", txHash: "TOP-UP", depositedMicroUsd: "11" }
      ]);
      expect(api.v1.listDeploymentDeposits).toHaveBeenCalledWith(
        { owners: `${OWNER},akash1other`, dseq: undefined, from: from.toISOString(), to: to.toISOString(), limit: 1000, after: undefined },
        { signal: expect.any(AbortSignal) }
      );
    });

    it("asks for twenty owners at a time", async () => {
      const { service, api } = setup({ pages: [{ deposits: [], nextCursor: null }] });
      const owners = Array.from({ length: 41 }, (_, index) => `akash1owner${index}`);

      await service.findDeposits({ owners, from: SINCE, to: UNTIL });

      expect(api.v1.listDeploymentDeposits.mock.calls.map(([query]) => query.owners.split(",").length)).toEqual([20, 20, 1]);
      expect(api.v1.listDeploymentDeposits.mock.calls[2][0].owners).toBe("akash1owner40");
    });

    it("answers an empty list without asking when there are no owners or the window is empty", async () => {
      const { service, api } = setup({ pages: [{ deposits: [buildDeposit({})], nextCursor: null }] });

      expect(await service.findDeposits({ owners: [], from: SINCE, to: UNTIL })).toEqual([]);
      expect(await service.findDeposits({ owners: [OWNER], from: UNTIL, to: UNTIL })).toEqual([]);
      expect(await service.findDeposits({ owners: [OWNER], from: UNTIL, to: SINCE })).toEqual([]);
      expect(api.v1.listDeploymentDeposits).not.toHaveBeenCalled();
    });
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ pages: [{ deposits: [], nextCursor: null }], transactionCode: 0, timeoutMs: 1 });

    await service.findDeposits({ owners: [OWNER], from: SINCE, to: UNTIL });
    await service.findTxResult(HASH);
    await service.findTip();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.listDeploymentDeposits.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.v1.getTransaction.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.v1.getDeploymentDepositsTip.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: {
    pages?: DepositsPage[];
    transactionCode?: number;
    tipDatetime?: string;
    isRebuilding?: boolean;
    failure?: Error;
    timeoutMs?: number;
  }) {
    const api = mockDeep<ChainIndexerApiClient>();
    const pages = input.pages ?? [];
    pages.slice(0, -1).forEach(page => api.v1.listDeploymentDeposits.mockResolvedValueOnce({ data: page }));
    api.v1.listDeploymentDeposits.mockResolvedValue({ data: pages[pages.length - 1] });
    if (input.failure) {
      api.v1.getTransaction.mockRejectedValue(input.failure);
      api.v1.getDeploymentDepositsTip.mockRejectedValue(input.failure);
    } else {
      api.v1.getDeploymentDepositsTip.mockResolvedValue({
        data: { height: 16, datetime: input.tipDatetime ?? "2026-12-01T00:00:00.000Z", rebuilding: input.isRebuilding ?? false }
      });
      api.v1.getTransaction.mockResolvedValue({ data: mockDeep<Transaction>({ code: input.transactionCode ?? 0 }) });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerDeploymentDepositsService(api, config), api };
  }

  function buildDeposit(overrides: Partial<Deposit>): Deposit {
    return {
      owner: OWNER,
      dseq: "42",
      kind: "top_up",
      height: 10,
      datetime: "2026-12-01T00:01:00.000Z",
      txHash: "AB12",
      denom: "uakt",
      amount: "500000",
      microUsd: 250000,
      ...overrides
    };
  }
});
