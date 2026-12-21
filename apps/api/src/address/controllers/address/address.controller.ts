import { createOtelLogger } from "@akashnetwork/logging/otel";
import assert from "http-assert";
import { singleton } from "tsyringe";

import { GetAddressTransactionsParams, GetAddressTransactionsResponse } from "@src/address/http-schemas/address.schema";
import { AddressService } from "@src/address/services/address/address.service";
import {
  ChainIndexerAddressTransactionsService,
  MAX_DELEGATED_ADDRESS_TRANSACTIONS_SKIP
} from "@src/chain-indexer/services/address-transactions/chain-indexer-address-transactions.service";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { TransactionService } from "@src/transaction/services/transaction/transaction.service";

const logger = createOtelLogger({ context: "AddressController" });

@singleton()
export class AddressController {
  constructor(
    private readonly addressService: AddressService,
    private readonly transactionService: TransactionService,
    private readonly chainIndexerDelegation: ChainIndexerDelegationService,
    private readonly chainIndexerTransactions: ChainIndexerAddressTransactionsService
  ) {}

  async getAddressDetails(address: string) {
    return this.addressService.getAddressDetails(address);
  }

  /** On the legacy chain database a chain-indexer outage falls back to the legacy path instead of a 500; under `CHAIN_DB_SOURCE=chain-indexer` it fails, and a skip chain-indexer refuses is a 400 either way. */
  async getTransactions({ address, ...query }: GetAddressTransactionsParams): Promise<GetAddressTransactionsResponse> {
    if (this.chainIndexerDelegation.isEnabled("addressTransactions")) {
      assert(query.skip <= MAX_DELEGATED_ADDRESS_TRANSACTIONS_SKIP, 400, `skip must be at most ${MAX_DELEGATED_ADDRESS_TRANSACTIONS_SKIP}`);
      try {
        return await this.chainIndexerTransactions.getTransactionsByAddress(address, query.skip, query.limit);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "addressTransactions", address, error });
        if (this.chainIndexerDelegation.isChainIndexerOnly("addressTransactions")) throw error;
      }
    }
    return this.transactionService.getTransactionsByAddress(address, query.skip, query.limit);
  }
}
