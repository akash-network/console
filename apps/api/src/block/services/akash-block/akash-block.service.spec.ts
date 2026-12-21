import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { GetBlockByHeightResponse, ListBlocksResponse } from "@src/block/http-schemas/block.schema";
import type { AkashBlockRepository } from "@src/block/repositories/akash-block/akash-block.repository";
import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import type { ChainIndexerBlocksService } from "@src/chain-indexer/services/blocks/chain-indexer-blocks.service";
import type { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { AkashBlockService } from "./akash-block.service";

describe(AkashBlockService.name, () => {
  describe("getBlocks", () => {
    it("reads the legacy database while blocks are not delegated", async () => {
      const { service, akashBlockRepository, chainIndexerBlocks, legacyBlocks } = setup({ delegated: false });

      expect(await service.getBlocks(5)).toBe(legacyBlocks);
      expect(akashBlockRepository.getBlocks).toHaveBeenCalledWith(5);
      expect(chainIndexerBlocks.getBlocks).not.toHaveBeenCalled();
    });

    it("serves from chain-indexer once blocks are delegated", async () => {
      const { service, akashBlockRepository, chainIndexerBlocks, chainIndexerDelegation, delegatedBlocks } = setup({ delegated: true });

      expect(await service.getBlocks(5)).toBe(delegatedBlocks);
      expect(chainIndexerDelegation.isEnabled).toHaveBeenCalledWith("blocks");
      expect(chainIndexerBlocks.getBlocks).toHaveBeenCalledWith(5);
      expect(akashBlockRepository.getBlocks).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, akashBlockRepository, legacyBlocks } = setup({ delegated: true, chainIndexerFails: true });

      expect(await service.getBlocks(5)).toBe(legacyBlocks);
      expect(akashBlockRepository.getBlocks).toHaveBeenCalledWith(5);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, akashBlockRepository } = setup({ delegated: true, chainIndexerFails: true, chainIndexerOnly: true });

      await expect(service.getBlocks(5)).rejects.toThrow("chain-indexer is down");
      expect(akashBlockRepository.getBlocks).not.toHaveBeenCalled();
    });
  });

  describe("getBlockWithTransactionsByHeight", () => {
    it("reads the legacy database while blocks are not delegated", async () => {
      const { service, akashBlockRepository, chainIndexerBlocks, legacyBlock } = setup({ delegated: false });

      expect(await service.getBlockWithTransactionsByHeight(42)).toBe(legacyBlock);
      expect(akashBlockRepository.getBlockWithTransactionsByHeight).toHaveBeenCalledWith(42);
      expect(chainIndexerBlocks.getBlockWithTransactionsByHeight).not.toHaveBeenCalled();
    });

    it("serves from chain-indexer once blocks are delegated, including a block it does not have", async () => {
      const { service, akashBlockRepository, chainIndexerBlocks, delegatedBlock } = setup({ delegated: true });
      chainIndexerBlocks.getBlockWithTransactionsByHeight.mockImplementation(async height => (height === 42 ? delegatedBlock : null));

      expect(await service.getBlockWithTransactionsByHeight(42)).toBe(delegatedBlock);
      expect(await service.getBlockWithTransactionsByHeight(43)).toBeNull();
      expect(akashBlockRepository.getBlockWithTransactionsByHeight).not.toHaveBeenCalled();
    });

    it("falls back to the legacy database when chain-indexer fails", async () => {
      const { service, akashBlockRepository, legacyBlock } = setup({ delegated: true, chainIndexerFails: true });

      expect(await service.getBlockWithTransactionsByHeight(42)).toBe(legacyBlock);
      expect(akashBlockRepository.getBlockWithTransactionsByHeight).toHaveBeenCalledWith(42);
    });

    it("passes chain-indexer's failure on when the chain database has no legacy table to fall back on", async () => {
      const { service, akashBlockRepository } = setup({ delegated: true, chainIndexerFails: true, chainIndexerOnly: true });

      await expect(service.getBlockWithTransactionsByHeight(42)).rejects.toThrow("chain-indexer is down");
      expect(akashBlockRepository.getBlockWithTransactionsByHeight).not.toHaveBeenCalled();
    });
  });

  function setup(input: { delegated: boolean; chainIndexerFails?: boolean; chainIndexerOnly?: boolean }) {
    MemoryCacheEngine.clearAllCaches();

    const legacyBlocks = mock<ListBlocksResponse>();
    const delegatedBlocks = mock<ListBlocksResponse>();
    const legacyBlock = mock<GetBlockByHeightResponse>();
    const delegatedBlock = mock<GetBlockByHeightResponse>();

    const akashBlockRepository = mock<AkashBlockRepository>();
    akashBlockRepository.getBlocks.mockResolvedValue(legacyBlocks);
    akashBlockRepository.getBlockWithTransactionsByHeight.mockResolvedValue(legacyBlock);

    const chainIndexerDelegation = mock<ChainIndexerDelegationService>();
    chainIndexerDelegation.isEnabled.mockReturnValue(input.delegated);
    chainIndexerDelegation.isChainIndexerOnly.calledWith("blocks").mockReturnValue(input.chainIndexerOnly ?? false);

    const chainIndexerBlocks = mock<ChainIndexerBlocksService>();
    if (input.chainIndexerFails) {
      chainIndexerBlocks.getBlocks.mockRejectedValue(new Error("chain-indexer is down"));
      chainIndexerBlocks.getBlockWithTransactionsByHeight.mockRejectedValue(new Error("chain-indexer is down"));
    } else {
      chainIndexerBlocks.getBlocks.mockResolvedValue(delegatedBlocks);
      chainIndexerBlocks.getBlockWithTransactionsByHeight.mockResolvedValue(delegatedBlock);
    }

    const service = new AkashBlockService(akashBlockRepository, chainIndexerDelegation, chainIndexerBlocks);

    return { service, akashBlockRepository, chainIndexerDelegation, chainIndexerBlocks, legacyBlocks, delegatedBlocks, legacyBlock, delegatedBlock };
  }
});
