import { MsgCreateBid as MsgCreateBidV4 } from "@akashnetwork/akash-api/akash/market/v1beta4";
import { MsgCreateBid as MsgCreateBidV5 } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { inject, singleton } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

type ChainIndexerGpuDeployment = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listGpuDeploymentBids"]>>["data"]["deployments"][number];
type ChainIndexerBid = ChainIndexerGpuDeployment["bids"][number];

export interface IndexedGpuBid {
  height: number;
  placedAt: Date;
  txHash: string;
  type: string;
  data: Uint8Array;
}

export interface IndexedGpuDeployment {
  owner: string;
  dseq: string;
  bids: IndexedGpuBid[];
}

const MAX_PAGE_SIZE = 500;

/** Reads single-gpu deployments and their bids from chain-indexer, with each bid encoded back into the message bytes the bid decoder reads. */
@singleton()
export class ChainIndexerGpuDeploymentBidsService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async *listPages(minHeight: number): AsyncGenerator<IndexedGpuDeployment[]> {
    let after: string | undefined;

    do {
      const { data } = await this.#api.v1.listGpuDeploymentBids(
        { minHeight, limit: MAX_PAGE_SIZE, after },
        { signal: AbortSignal.timeout(this.#config.CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS) }
      );
      yield data.deployments.map(deployment => ({ owner: deployment.owner, dseq: deployment.dseq, bids: deployment.bids.map(toIndexedBid) }));
      after = data.nextCursor ?? undefined;
    } while (after);
  }
}

function toIndexedBid(bid: ChainIndexerBid): IndexedGpuBid {
  if (bid.data === null) throw new Error(`chain-indexer holds no body for the bid in ${bid.txHash}`);

  return { height: bid.height, placedAt: new Date(bid.datetime), txHash: bid.txHash, type: bid.type, data: encodeBid(bid.type, bid.data) };
}

function encodeBid(type: string, json: unknown): Uint8Array {
  return type.includes("v1beta5")
    ? MsgCreateBidV5.encode(MsgCreateBidV5.fromJSON(json)).finish()
    : MsgCreateBidV4.encode(MsgCreateBidV4.fromJSON(json)).finish();
}
