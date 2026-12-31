import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerOwnerWalletFreezesService } from "./chain-indexer-owner-wallet-freezes.service";

const HEIGHTS = { firstHeight: 29_880_227, lastHeight: 29_970_000 };

describe(ChainIndexerOwnerWalletFreezesService.name, () => {
  it("serves chain-indexer's count for the two heights", async () => {
    const { service, api } = setup({ count: 7 });

    expect(await service.countBetweenHeights(HEIGHTS)).toBe(7);
    expect(api.v1.getOwnerWalletFreezeCount).toHaveBeenCalledWith(HEIGHTS, { signal: expect.any(AbortSignal) });
  });

  it("sums a range longer than one request may cover, window after window with no block counted twice", async () => {
    const { service, api } = setup({ count: 2 });

    expect(await service.countBetweenHeights({ firstHeight: 1_000, lastHeight: 1_001_000 })).toBe(6);
    expect(api.v1.getOwnerWalletFreezeCount.mock.calls.map(([heights]) => heights)).toEqual([
      { firstHeight: 1_000, lastHeight: 500_999 },
      { firstHeight: 501_000, lastHeight: 1_000_999 },
      { firstHeight: 1_001_000, lastHeight: 1_001_000 }
    ]);
  });

  it("asks once for a range of exactly the blocks one request may cover", async () => {
    const { service, api } = setup({ count: 4 });

    expect(await service.countBetweenHeights({ firstHeight: 1, lastHeight: 500_000 })).toBe(4);
    expect(api.v1.getOwnerWalletFreezeCount).toHaveBeenCalledTimes(1);
    expect(api.v1.getOwnerWalletFreezeCount).toHaveBeenCalledWith({ firstHeight: 1, lastHeight: 500_000 }, { signal: expect.any(AbortSignal) });
  });

  it("passes on a failure so the caller can fall back", async () => {
    const failure = new ApiError(409, {}, "GET /v1/wallet-freezes/owner-count → 409");
    const { service } = setup({ failure });

    await expect(service.countBetweenHeights(HEIGHTS)).rejects.toBe(failure);
  });

  it("aborts the request once the configured timeout elapses", async () => {
    const { service, api } = setup({ count: 0, timeoutMs: 1 });

    await service.countBetweenHeights(HEIGHTS);
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.getOwnerWalletFreezeCount.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: { count?: number; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.getOwnerWalletFreezeCount.mockRejectedValue(input.failure);
    } else {
      api.v1.getOwnerWalletFreezeCount.mockResolvedValue({ data: { count: input.count ?? 0 } });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerOwnerWalletFreezesService(api, config), api };
  }
});
