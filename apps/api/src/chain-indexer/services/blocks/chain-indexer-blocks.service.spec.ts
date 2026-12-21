import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerBlocksService } from "./chain-indexer-blocks.service";

type ListedBlock = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listBlocks"]>>["data"][number];
type Block = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getBlock"]>>["data"];

const PROPOSER = {
  address: "A1B2C3",
  operatorAddress: "akashvaloper1alice",
  accountAddress: "akash1alice",
  moniker: "Alice",
  avatarUrl: "https://keybase.example/alice.png"
};
const UNKNOWN_PROPOSER = { address: "D4E5F6", operatorAddress: null, accountAddress: null, moniker: null, avatarUrl: null };

describe(ChainIndexerBlocksService.name, () => {
  describe("getBlocks", () => {
    it("serves the legacy block list shape, with the proposer's account address as its address", async () => {
      const { service, api } = setup({ blocks: [buildListedBlock({ height: 42, transactionCount: 3, totalTransactionCount: 900 })] });

      const blocks = await service.getBlocks(5);

      expect(blocks).toEqual([
        {
          height: 42,
          proposer: { address: "akash1alice", operatorAddress: "akashvaloper1alice", moniker: "Alice", avatarUrl: "https://keybase.example/alice.png" },
          transactionCount: 3,
          totalTransactionCount: 900,
          datetime: "2026-09-25T21:44:19.314Z"
        }
      ]);
      expect(api.v1.listBlocks).toHaveBeenCalledWith({ limit: 5 }, { signal: expect.any(AbortSignal) });
    });

    it("keeps a block whose proposer is not a known validator, with empty names", async () => {
      const { service } = setup({ blocks: [buildListedBlock({ proposer: UNKNOWN_PROPOSER })] });

      const [block] = await service.getBlocks(1);

      expect(block.proposer).toEqual({ address: "", operatorAddress: "", moniker: "", avatarUrl: null });
    });
  });

  describe("getBlockWithTransactionsByHeight", () => {
    it("serves the legacy block page shape, summing gas over the block's transactions", async () => {
      const { service, api } = setup({
        block: buildBlock({
          transactions: [
            {
              index: 0,
              hash: "AB12",
              code: 0,
              error: null,
              gasUsed: 50,
              gasWanted: 70,
              fee: [
                { denom: "uakt", amount: "1250" },
                { denom: "uusdc", amount: "9" }
              ],
              memo: "rent",
              messages: [
                { index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "2500" } },
                { index: 1, type: "/cosmos.gov.v1.MsgVote", amount: null }
              ]
            },
            { index: 1, hash: "CD34", code: 11, error: "out of gas", gasUsed: 5, gasWanted: 6, fee: [], memo: null, messages: [] }
          ]
        })
      });

      const block = await service.getBlockWithTransactionsByHeight(42);

      expect(block).toEqual({
        height: 42,
        datetime: "2026-09-25T21:44:19.314Z",
        proposer: { address: "akash1alice", operatorAddress: "akashvaloper1alice", moniker: "Alice", avatarUrl: "https://keybase.example/alice.png" },
        hash: "BLOCKHASH",
        gasUsed: 55,
        gasWanted: 76,
        transactions: [
          {
            hash: "AB12",
            isSuccess: true,
            error: null,
            fee: 1250,
            datetime: "2026-09-25T21:44:19.314Z",
            messages: [
              { id: "AB12-0", type: "/cosmos.bank.v1beta1.MsgSend", amount: 2500 },
              { id: "AB12-1", type: "/cosmos.gov.v1.MsgVote", amount: 0 }
            ]
          },
          { hash: "CD34", isSuccess: false, error: "out of gas", fee: 0, datetime: "2026-09-25T21:44:19.314Z", messages: [] }
        ]
      });
      expect(api.v1.getBlock).toHaveBeenCalledWith({ height: 42 }, { signal: expect.any(AbortSignal) });
    });

    it("leaves the avatar out for a proposer without one", async () => {
      const { service } = setup({ block: buildBlock({ proposer: UNKNOWN_PROPOSER }) });

      const block = await service.getBlockWithTransactionsByHeight(42);

      expect(block?.proposer).toEqual({ address: "", operatorAddress: "", moniker: "", avatarUrl: undefined });
    });

    it("returns null for a height chain-indexer has no block at", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/blocks/{height} → 404") });

      expect(await service.getBlockWithTransactionsByHeight(99)).toBeNull();
    });

    it.each([0, -5, 2.5, Number.NaN])("returns null for %s without asking chain-indexer, since no block has that height", async height => {
      const { service, api } = setup({});

      expect(await service.getBlockWithTransactionsByHeight(height)).toBeNull();
      expect(api.v1.getBlock).not.toHaveBeenCalled();
    });

    it("asks chain-indexer for the chain's first block", async () => {
      const { service, api } = setup({ failure: new ApiError(404, {}, "GET /v1/blocks/{height} → 404") });

      await service.getBlockWithTransactionsByHeight(1);

      expect(api.v1.getBlock).toHaveBeenCalledWith({ height: 1 }, { signal: expect.any(AbortSignal) });
    });

    it("passes on any other failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/blocks/{height} → 500");
      const { service } = setup({ failure });

      await expect(service.getBlockWithTransactionsByHeight(42)).rejects.toBe(failure);
    });
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ blocks: [], timeoutMs: 1 });

    await service.getBlocks(5);
    await new Promise(resolve => setTimeout(resolve, 20));

    const [, options] = api.v1.listBlocks.mock.calls[0];
    expect(options?.signal?.aborted).toBe(true);
  });

  function buildListedBlock(overrides: Partial<ListedBlock>): ListedBlock {
    return {
      height: 42,
      datetime: "2026-09-25T21:44:19.314Z",
      hash: "BLOCKHASH",
      proposer: PROPOSER,
      transactionCount: 0,
      totalTransactionCount: 0,
      ...overrides
    };
  }

  function buildBlock(overrides: Partial<Block>): Block {
    return {
      height: 42,
      datetime: "2026-09-25T21:44:19.314Z",
      hash: "BLOCKHASH",
      parentHash: null,
      proposer: PROPOSER,
      transactionCount: 0,
      transactions: [],
      ...overrides
    };
  }

  function setup(input: { blocks?: ListedBlock[]; block?: Block; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    api.v1.listBlocks.mockResolvedValue({ data: input.blocks ?? [] });
    if (input.failure) {
      api.v1.getBlock.mockRejectedValue(input.failure);
    } else if (input.block) {
      api.v1.getBlock.mockResolvedValue({ data: input.block });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerBlocksService(api, config), api };
  }
});
