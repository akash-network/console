import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { BlockchainStatusService } from "../../services/blockchain-status/blockchain-status.service";
import { BlockchainStatusController } from "./blockchain-status.controller";

describe(BlockchainStatusController.name, () => {
  it("delegates to BlockchainStatusService and returns the result", async () => {
    const { controller, blockchainStatusService } = setup();
    blockchainStatusService.getStatus.mockResolvedValue({ isBlockchainReachable: true, latestBlockHeight: 42 });

    const result = await controller.getStatus();

    expect(result).toEqual({ isBlockchainReachable: true, latestBlockHeight: 42 });
  });

  function setup() {
    const blockchainStatusService = mock<BlockchainStatusService>();
    const controller = new BlockchainStatusController(blockchainStatusService);

    return { controller, blockchainStatusService };
  }
});
