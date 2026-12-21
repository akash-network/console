import { createOtelLogger } from "@akashnetwork/logging/otel";
import { singleton } from "tsyringe";

import { GetAddressTransactionsResponse } from "@src/address/http-schemas/address.schema";
import { Memoize } from "@src/caching/helpers";
import { ChainIndexerAddressTransactionsService } from "@src/chain-indexer/services/address-transactions/chain-indexer-address-transactions.service";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { ChainIndexerTransactionsService } from "@src/chain-indexer/services/transactions/chain-indexer-transactions.service";
import { GetTransactionByHashResponse, ListTransactionsResponse } from "@src/transaction/http-schemas/transaction.schema";
import { TransactionRepository } from "@src/transaction/repositories/transaction/transaction.repository";
import { averageBlockTime } from "@src/utils/constants";

const logger = createOtelLogger({ context: "TransactionService" });

/** On the legacy chain database a chain-indexer outage falls back to the legacy repository instead of a 500; under `CHAIN_DB_SOURCE=chain-indexer` it fails. */
@singleton()
export class TransactionService {
  constructor(
    private readonly transactionRepository: TransactionRepository,
    private readonly chainIndexerDelegation: ChainIndexerDelegationService,
    private readonly chainIndexerTransactions: ChainIndexerTransactionsService,
    private readonly chainIndexerAddressTransactions: ChainIndexerAddressTransactionsService
  ) {}

  @Memoize({ ttlInSeconds: averageBlockTime, maxEntries: 500 })
  async getTransactions(limit: number): Promise<ListTransactionsResponse> {
    if (this.chainIndexerDelegation.isEnabled("transactions")) {
      try {
        return await this.chainIndexerTransactions.getTransactions(limit);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "transactions", error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("transactions")) throw error;
      }
    }
    return await this.transactionRepository.getTransactions(limit);
  }

  @Memoize({ ttlInSeconds: 60, maxEntries: 500 })
  async getTransactionByHash(hash: string): Promise<GetTransactionByHashResponse | null> {
    if (this.chainIndexerDelegation.isEnabled("transactions")) {
      try {
        return await this.chainIndexerTransactions.getTransactionByHash(hash);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "transactions", hash, error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("transactions")) throw error;
      }
    }
    return await this.transactionRepository.getTransactionByHash(hash);
  }

  @Memoize({ ttlInSeconds: averageBlockTime, maxEntries: 500 })
  async getTransactionsByAddress(address: string, skip: number, limit: number): Promise<GetAddressTransactionsResponse> {
    const transactions = await this.transactionRepository.findTransactionsByAddress(address, skip, limit + 1);

    return { results: transactions.slice(0, limit), hasMore: transactions.length > limit };
  }

  async getLatestTransactionsByAddress(address: string, limit: number): Promise<GetAddressTransactionsResponse["results"]> {
    if (this.chainIndexerDelegation.isEnabled("addressTransactions")) {
      try {
        return (await this.chainIndexerAddressTransactions.getTransactionsByAddress(address, 0, limit)).results;
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "addressTransactions", address, error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("addressTransactions")) throw error;
      }
    }
    return await this.transactionRepository.findTransactionsByAddress(address, 0, limit);
  }
}
