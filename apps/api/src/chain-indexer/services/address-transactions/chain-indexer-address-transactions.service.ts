import { inject, singleton } from "tsyringe";

import type { GetAddressTransactionsResponse } from "@src/address/http-schemas/address.schema";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import { sumUaktFee, toLegacyError, toLegacyMessage } from "@src/chain-indexer/lib/legacy-transaction/legacy-transaction";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";

/** chain-indexer serves deeper pages only through its cursor, which the legacy skip/limit contract cannot carry. */
export const MAX_DELEGATED_ADDRESS_TRANSACTIONS_SKIP = 10_000;

type ChainIndexerTransaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listAddressTransactions"]>>["data"]["transactions"][number];

/** Serves the legacy address history shape from chain-indexer. */
@singleton()
export class ChainIndexerAddressTransactionsService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async getTransactionsByAddress(address: string, skip: number, limit: number): Promise<GetAddressTransactionsResponse> {
    const { data } = await this.#api.v1.listAddressTransactions(
      { address, skip, limit },
      { signal: AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS) }
    );
    return { results: data.transactions.map(toLegacyTransaction), hasMore: data.hasMore };
  }
}

function toLegacyTransaction(tx: ChainIndexerTransaction): GetAddressTransactionsResponse["results"][number] {
  const isReceiver = tx.roles.includes("receiver");
  return {
    height: tx.height,
    datetime: tx.datetime,
    hash: tx.hash,
    isSuccess: tx.code === 0,
    error: toLegacyError(tx),
    gasUsed: tx.gasUsed,
    gasWanted: tx.gasWanted,
    fee: sumUaktFee(tx.fee),
    memo: tx.memo ?? "",
    isSigner: tx.roles.includes("signer"),
    messages: tx.messages.map(message => ({ ...toLegacyMessage(tx.hash, message), isReceiver }))
  };
}
