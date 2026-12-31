import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type {
  AllowanceChange,
  AllowanceChangesQuery,
  IndexedTx
} from "@src/billing/repositories/deployment-allowance-history/deployment-allowance-history.repository";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

type ChainIndexerGrantChange = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listGrantChanges"]>>["data"][number];

const MSG_GRANT_TYPE_URL = `/${MsgGrant.$type}`;
const TRANSACTION_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;
const NO_MESSAGE_BYTES = new Uint8Array();

/** Serves the legacy grant history lookups of the deployment allowance reconcile from chain-indexer. */
@singleton()
export class ChainIndexerGrantChangesService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async findTx(hash: string): Promise<IndexedTx | undefined> {
    if (!TRANSACTION_HASH_PATTERN.test(hash)) return undefined;

    try {
      const { data } = await this.#api.v1.getTransaction({ hash }, { signal: this.#deadline() });
      return { height: data.height, txIndex: data.index, isSucceeded: data.code === 0 };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  async findChanges({ granter, grantee, msgTypeUrl, afterHeight, before }: AllowanceChangesQuery): Promise<AllowanceChange[]> {
    const { data } = await this.#api.v1.listGrantChanges(
      { granter, grantee, msgTypeUrl, afterHeight, beforeHeight: before.height, beforeTxIndex: before.txIndex },
      { signal: this.#deadline() }
    );
    return data.map(toAllowanceChange);
  }

  async findTipTime(): Promise<Date | undefined> {
    const { data } = await this.#api.v1.listBlocks({ limit: 1 }, { signal: this.#deadline() });
    return data.length ? new Date(data[0].datetime) : undefined;
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
  }
}

/** Replaying an allowance decodes only a grant's bytes, so only a grant is encoded back from the proto JSON chain-indexer serves. */
function toAllowanceChange(change: ChainIndexerGrantChange): AllowanceChange {
  return {
    height: change.height,
    txIndex: change.txIndex,
    msgIndex: change.msgIndex,
    type: change.type,
    data: change.type === MSG_GRANT_TYPE_URL ? MsgGrant.encode(MsgGrant.fromJSON(change.data)).finish() : NO_MESSAGE_BYTES,
    spentByGranter: change.spentByGranter,
    receivedByGranter: change.receivedByGranter
  };
}
