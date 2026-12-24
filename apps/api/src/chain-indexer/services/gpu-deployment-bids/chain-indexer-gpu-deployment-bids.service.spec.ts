import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { Registry } from "@src/billing/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/billing/providers/type-registry.provider";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { decodeGpuBid } from "@src/gpu/lib/gpu-bid-decoder/gpu-bid-decoder";
import { ChainIndexerGpuDeploymentBidsService } from "./chain-indexer-gpu-deployment-bids.service";

type Page = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listGpuDeploymentBids"]>>["data"];
type Bid = Page["deployments"][number]["bids"][number];

const BID_TYPE = "/akash.market.v1beta5.MsgCreateBid";
const LEGACY_BID_TYPE = "/akash.market.v1beta4.MsgCreateBid";

const SANDBOX_BID_AS_CHAIN_INDEXER_SERVES_IT = {
  id: { owner: "akash1yt4kjcmmw6ald3vmdn9r7xskfw2qtpav9tfn23", dseq: "3939426", gseq: 1, oseq: 1, provider: "akash104w96sp7wm60wpznffgeuq0gmxs58uzev22q8u" },
  price: { denom: "uact", amount: "3.43008" },
  deposit: { amount: { denom: "uakt", amount: "500000" }, sources: ["balance"] },
  resources_offer: [
    {
      resources: {
        id: 1,
        cpu: { units: { val: "500" } },
        memory: { quantity: { val: "268435456" } },
        storage: [{ name: "default", quantity: { val: "134217728" } }],
        gpu: { units: { val: "1" }, attributes: [{ key: "vendor/nvidia/model/pro6000se", value: "true" }] },
        endpoints: [{}]
      },
      count: 1
    }
  ]
};
const SANDBOX_BID_BYTES_IN_THE_LEGACY_DATABASE =
  "CmUKLGFrYXNoMXl0NGtqY21tdzZhbGQzdm1kbjlyN3hza2Z3MnF0cGF2OXRmbjIzEOK48AEYASABKixha2FzaDEwNHc5NnNwN3dtNjB3cHpuZmZnZXVxMGdteHM1OHV6ZXYyMnE4dRIbCgR1YWN0EhMzNDMwMDgwMDAwMDAwMDAwMDAwGhMKDgoEdWFrdBIGNTAwMDAwKgEBImYKYggBEgcKBQoDNTAwGg0KCwoJMjY4NDM1NDU2IhYKB2RlZmF1bHQSCwoJMTM0MjE3NzI4KiwKAwoBMRIlCh12ZW5kb3IvbnZpZGlhL21vZGVsL3BybzYwMDBzZRIEdHJ1ZTIAEAE=";

describe(ChainIndexerGpuDeploymentBidsService.name, () => {
  it("serves each deployment with its bids, their block time as a date", async () => {
    const { service, api } = setup({
      pages: [
        {
          deployments: [
            { owner: "akash1owner", dseq: "42", createdHeight: 120, bids: [buildBid({ height: 121, datetime: "2026-12-01T00:01:36.000Z", txHash: "AB12" })] },
            { owner: "akash1other", dseq: "43", createdHeight: 121, bids: [] }
          ],
          nextCursor: null
        }
      ]
    });

    const pages = await collect(service.listPages(100));

    expect(pages).toEqual([
      [
        {
          owner: "akash1owner",
          dseq: "42",
          bids: [{ height: 121, placedAt: new Date("2026-12-01T00:01:36.000Z"), txHash: "AB12", type: BID_TYPE, data: expect.any(Uint8Array) }]
        },
        { owner: "akash1other", dseq: "43", bids: [] }
      ]
    ]);
    expect(api.v1.listGpuDeploymentBids).toHaveBeenCalledWith({ minHeight: 100, limit: 500, after: undefined }, { signal: expect.any(AbortSignal) });
  });

  it("encodes a bid into bytes that decode to the same bid as the bytes the legacy database holds", async () => {
    const typeRegistry = container.createChildContainer().resolve<Registry>(TYPE_REGISTRY);
    const { service } = setup({
      pages: [
        {
          deployments: [{ owner: "akash1owner", dseq: "42", createdHeight: 120, bids: [buildBid({ data: SANDBOX_BID_AS_CHAIN_INDEXER_SERVES_IT })] }],
          nextCursor: null
        }
      ]
    });

    const [[deployment]] = await collect(service.listPages(100));

    const fromChainIndexer = decodeGpuBid(typeRegistry, deployment.bids[0]);
    const fromLegacy = decodeGpuBid(typeRegistry, { type: BID_TYPE, data: Buffer.from(SANDBOX_BID_BYTES_IN_THE_LEGACY_DATABASE, "base64") });
    expect(fromChainIndexer).toEqual(fromLegacy);
    expect(fromChainIndexer).toEqual(
      expect.objectContaining({
        provider: "akash104w96sp7wm60wpznffgeuq0gmxs58uzev22q8u",
        denom: "uact",
        amountPerBlock: 3.43008,
        gpuUnits: 1,
        cpuUnits: 500,
        gpus: [expect.objectContaining({ vendor: "nvidia", model: "pro6000se" })]
      })
    );
  });

  it("encodes a bid of the earlier market version with that version's type", async () => {
    const typeRegistry = container.createChildContainer().resolve<Registry>(TYPE_REGISTRY);
    const legacyBid = { order: { owner: "akash1owner", dseq: "42", gseq: 2, oseq: 3 }, provider: "akash1provider", price: { denom: "uakt", amount: "7" } };
    const { service } = setup({
      pages: [
        {
          deployments: [{ owner: "akash1owner", dseq: "42", createdHeight: 120, bids: [buildBid({ type: LEGACY_BID_TYPE, data: legacyBid })] }],
          nextCursor: null
        }
      ]
    });

    const [[deployment]] = await collect(service.listPages(100));

    expect(decodeGpuBid(typeRegistry, deployment.bids[0])).toEqual(expect.objectContaining({ provider: "akash1provider", gseq: 2, oseq: 3, denom: "uakt" }));
  });

  it("yields every page, asking for each with the cursor of the page before", async () => {
    const { service, api } = setup({
      pages: [
        { deployments: [{ owner: "akash1owner", dseq: "1", createdHeight: 120, bids: [] }], nextCursor: "120-7" },
        { deployments: [{ owner: "akash1owner", dseq: "2", createdHeight: 121, bids: [] }], nextCursor: "121-8" },
        { deployments: [{ owner: "akash1owner", dseq: "3", createdHeight: 122, bids: [] }], nextCursor: null }
      ]
    });

    const pages = await collect(service.listPages(100));

    expect(pages.map(page => page.map(deployment => deployment.dseq))).toEqual([["1"], ["2"], ["3"]]);
    expect(api.v1.listGpuDeploymentBids.mock.calls.map(([query]) => query.after)).toEqual([undefined, "120-7", "121-8"]);
  });

  it("fails for a bid chain-indexer holds no body of, instead of leaving it out", async () => {
    const { service } = setup({
      pages: [{ deployments: [{ owner: "akash1owner", dseq: "42", createdHeight: 120, bids: [buildBid({ txHash: "CD34", data: null })] }], nextCursor: null }]
    });

    await expect(collect(service.listPages(100))).rejects.toThrow("chain-indexer holds no body for the bid in CD34");
  });

  it("passes on a failure so the caller can fall back", async () => {
    const failure = new Error("socket hang up");
    const { service } = setup({ failure });

    await expect(collect(service.listPages(100))).rejects.toBe(failure);
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ pages: [{ deployments: [], nextCursor: null }], timeoutMs: 1 });

    await collect(service.listPages(100));
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.listGpuDeploymentBids.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: { pages?: Page[]; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.listGpuDeploymentBids.mockRejectedValue(input.failure);
    } else {
      const pages = input.pages ?? [];
      pages.slice(0, -1).forEach(page => api.v1.listGpuDeploymentBids.mockResolvedValueOnce({ data: page }));
      api.v1.listGpuDeploymentBids.mockResolvedValue({ data: pages[pages.length - 1] });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 30_000
    };
    return { service: new ChainIndexerGpuDeploymentBidsService(api, config), api };
  }

  function buildBid(overrides: Partial<Bid>): Bid {
    return { height: 121, datetime: "2026-12-01T00:01:36.000Z", txHash: "AB12", type: BID_TYPE, data: SANDBOX_BID_AS_CHAIN_INDEXER_SERVES_IT, ...overrides };
  }

  async function collect<T>(generator: AsyncGenerator<T>) {
    const out: T[] = [];
    for await (const item of generator) out.push(item);
    return out;
  }
});
