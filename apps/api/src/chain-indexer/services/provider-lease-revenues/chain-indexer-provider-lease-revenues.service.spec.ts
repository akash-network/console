import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerProviderLeaseRevenuesService } from "./chain-indexer-provider-lease-revenues.service";

type Revenues = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listProviderLeaseRevenues"]>>["data"];

const LEASES_CREATED = { memo: "managed wallet tx", afterHeight: 18515430 };

describe(ChainIndexerProviderLeaseRevenuesService.name, () => {
  it("serves each provider's host with its earnings as a number, in chain-indexer's order", async () => {
    const { service, api } = setup({
      revenues: [
        { hostUri: "https://provider.europlots.com:8443", usdEarned: "1234.56" },
        { hostUri: "https://provider.akash.pub:8443", usdEarned: "0.07" }
      ]
    });

    expect(await service.findRevenues(LEASES_CREATED)).toEqual([
      { provider: "https://provider.europlots.com:8443", usdEarned: 1234.56 },
      { provider: "https://provider.akash.pub:8443", usdEarned: 0.07 }
    ]);
    expect(api.v1.listProviderLeaseRevenues).toHaveBeenCalledWith(LEASES_CREATED, { signal: expect.any(AbortSignal) });
  });

  it("passes on a failure so the caller can fall back", async () => {
    const failure = new ApiError(500, {}, "GET /v1/provider-lease-revenues → 500");
    const { service } = setup({ failure });

    await expect(service.findRevenues(LEASES_CREATED)).rejects.toBe(failure);
  });

  it("aborts the request once the configured timeout elapses", async () => {
    const { service, api } = setup({ revenues: [], timeoutMs: 1 });

    await service.findRevenues(LEASES_CREATED);
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.listProviderLeaseRevenues.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: { revenues?: Revenues; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.listProviderLeaseRevenues.mockRejectedValue(input.failure);
    } else {
      api.v1.listProviderLeaseRevenues.mockResolvedValue({ data: input.revenues ?? [] });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 30_000
    };
    return { service: new ChainIndexerProviderLeaseRevenuesService(api, config), api };
  }
});
