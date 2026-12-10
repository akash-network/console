import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";
import type { GrantMessage } from "@src/dashboard/repositories/grant-message/grant-message.repository";

const MSG_GRANT_TYPE_URL = `/${MsgGrant.$type}`;
const MAX_PAGE_SIZE = 1000;

/** Serves the legacy grant message lookups of the trial credit spend backfill from chain-indexer. */
@singleton()
export class ChainIndexerGrantMessagesService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  /** chain-indexer knows an address from the transactions it signed or moved coins in, which a granter's first grant is one of. */
  async findFirstHeightOf(address: string): Promise<number | undefined> {
    try {
      const { data } = await this.#api.v1.getAddressFirstTransaction({ address }, { signal: this.#deadline() });
      return data.height;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  /** chain-indexer serves a grant as proto JSON, which is encoded back into the bytes the legacy database holds. */
  async findBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight: number }): Promise<GrantMessage[]> {
    const grants: GrantMessage[] = [];
    let after: string | undefined;

    do {
      const { data } = await this.#api.v1.listMessages(
        { type: MSG_GRANT_TYPE_URL, fromHeight: firstHeight, toHeight: lastHeight, limit: MAX_PAGE_SIZE, after },
        { signal: this.#deadline() }
      );
      for (const message of data.messages) {
        if (message.data === null) throw new Error(`chain-indexer holds no body for the grant at ${message.height}/${message.txIndex}/${message.index}`);

        grants.push({ height: message.height, grantedAt: new Date(message.datetime), data: MsgGrant.encode(MsgGrant.fromJSON(message.data)).finish() });
      }
      after = data.nextCursor ?? undefined;
    } while (after);

    return grants;
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
  }
}
