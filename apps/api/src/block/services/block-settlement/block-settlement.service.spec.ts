import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import MemoryCacheEngine from "@src/caching/memoryCacheEngine";
import type { BlockRepository } from "@src/chain/repositories/block.repository";
import { BlockSettlementService, SETTLED_BLOCK_MARGIN } from "./block-settlement.service";

describe(BlockSettlementService.name, () => {
  describe("isSettled", () => {
    it("settles a block the margin behind the processed tip", async () => {
      const { service } = setup({ latestProcessedHeight: 1_000 });

      expect(await service.isSettled(1_000 - SETTLED_BLOCK_MARGIN)).toBe(true);
    });

    it("does not settle a block inside the margin", async () => {
      const { service } = setup({ latestProcessedHeight: 1_000 });

      expect(await service.isSettled(1_000 - SETTLED_BLOCK_MARGIN + 1)).toBe(false);
    });

    it("does not settle a block past the processed tip", async () => {
      const { service } = setup({ latestProcessedHeight: 1_000 });

      expect(await service.isSettled(1_001)).toBe(false);
    });

    it("reads the processed tip once for lookups within a block time", async () => {
      const { service, blockRepository } = setup({ latestProcessedHeight: 1_000 });

      await service.isSettled(10);
      await service.isSettled(20);

      expect(blockRepository.getLatestProcessedHeight).toHaveBeenCalledTimes(1);
    });

    it("does not settle anything and logs the failure when the processed tip cannot be read", async () => {
      const error = new Error("chain database unavailable");
      const { service, logger } = setup({ latestProcessedHeight: error });

      expect(await service.isSettled(10)).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith({ event: "SETTLED_HEIGHT_LOOKUP_FAILED", height: 10, error });
    });
  });

  function setup(input: { latestProcessedHeight: number | Error }) {
    MemoryCacheEngine.clearAllCaches();
    const blockRepository = mock<BlockRepository>();
    if (input.latestProcessedHeight instanceof Error) {
      blockRepository.getLatestProcessedHeight.mockRejectedValue(input.latestProcessedHeight);
    } else {
      blockRepository.getLatestProcessedHeight.mockResolvedValue(input.latestProcessedHeight);
    }
    const logger = mock<LoggerService>();
    const service = new BlockSettlementService(blockRepository, () => logger);

    return { service, blockRepository, logger };
  }
});
